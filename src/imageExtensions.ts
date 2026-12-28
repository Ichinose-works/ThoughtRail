import { EditorState, RangeSet, StateEffect, StateField, type ChangeDesc, type Extension, type Text } from "@codemirror/state";
import { isolateHistory } from "@codemirror/commands";
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { loadVaultImagePresentation, type ImagePresentation } from "./services/vault";
import type { ImageAsset } from "./types";
import { imageWidthChange, MAX_IMAGE_WIDTH, MIN_IMAGE_WIDTH, parseThoughtRailImageReferences, type ThoughtRailImageReference } from "./utils/images";
import { bindImagePreviewControls, releaseImagePreviewControls, restoreImagePreviewControls } from "./imagePreviewControls";
import { OPEN_IMAGE_VIEWER } from "./components/ImageViewer";
import { IMAGE_LAYOUT_EVENT, IMAGE_LAYOUT_START_EVENT } from "./utils/editorScrollAnchor";
import { resourceDecorations } from "./resourceDecorations";
import { bindResourceSourceClick } from "./resourceSourceClick";
import { resourceSelectionLayoutChanged, resourceSourceSelection, resourceSourceSelectionExtensions } from "./resourceSourceSelection";
import { bindResourceObject } from "./resourceObject";
import { IMAGE_ASSETS_MISSING_EVENT } from "./utils/imageAssetList";
import { knownImageDimensions, imageDisplaySize, imageHeightLimit, imageRowPadding, pendingImageHeight, sameImageHeightLimit, type ImageHeightLimit } from "./utils/imageDimensions";
import { copyImageAssetToClipboard } from "./services/imageClipboard";

export const setThoughtRailImageAssets = StateEffect.define<readonly ImageAsset[]>();

const thoughtRailImageAssetsField = StateField.define<ReadonlyMap<string, ImageAsset>>({
  create: () => new Map(),
  update(value, transaction) {
    for (const effect of transaction.effects) {
      if (effect.is(setThoughtRailImageAssets)) {
        return new Map(effect.value.map((asset) => [asset.id, asset]));
      }
    }
    return value;
  }
});

interface LoadedImage { key: string; presentation?: ImagePresentation; error?: true }
const setLoadedImage = StateEffect.define<LoadedImage>();
const loadedImages = StateField.define<ReadonlyMap<string, LoadedImage>>({
  create: () => new Map(),
  update(value, transaction) {
    let next = value;
    for (const effect of transaction.effects) if (effect.is(setLoadedImage)) {
      next = new Map(next); (next as Map<string, LoadedImage>).set(effect.value.key, effect.value);
    }
    return next;
  }
});
const imageKey = (asset: ImageAsset) => `${asset.id}:${asset.sha256}:${asset.mimeType}`;

/** Editors stay mounted, so recover from a busy window without rebuilding the view. */
export const IMAGE_RETRY_DELAYS = [1000, 3000, 10000, 30000] as const;
interface ImageLoadFailure { attempts: number; due: boolean; timer?: ReturnType<typeof setTimeout> }

// One update used to scan the whole document for image syntax up to four times.
// Text values are immutable, so a parse can be shared by every reader of that version.
const imageReferenceCache = new WeakMap<Text, ThoughtRailImageReference[]>();
function imageReferencesOf(doc: Text) {
  let references = imageReferenceCache.get(doc);
  if (!references) { references = parseThoughtRailImageReferences(doc.toString()); imageReferenceCache.set(doc, references); }
  return references;
}

interface ImageViewport { width: number; limit: ImageHeightLimit }
const setImageViewport = StateEffect.define<ImageViewport>();
const imageViewport = StateField.define<ImageViewport>({
  create: () => ({ width: 720, limit: imageHeightLimit(typeof window === "undefined" ? 720 : window.innerHeight) }),
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(setImageViewport)) return effect.value;
    return value;
  }
});

const imageMeasurements = ViewPlugin.fromClass(class {
  destroyed = false;
  pending = new Set<string>();
  ready: LoadedImage[] = [];
  viewport: HTMLElement | null = null;
  resize?: ResizeObserver;
  preferences?: MutationObserver;
  failures = new Map<string, ImageLoadFailure>();
  missingAssets = "";
  constructor(readonly view: EditorView) { queueMicrotask(() => this.scan()); }
  refreshGeometry = () => {
    if (!this.viewport || this.destroyed || this.view.state.field(resourceSourceSelection).pointer) return;
    const width = this.view.contentDOM.clientWidth || this.viewport.clientWidth || 720;
    const percent = parseFloat(getComputedStyle(this.view.dom).getPropertyValue("--editor-image-height-percent")) || undefined;
    const limit = imageHeightLimit(this.viewport.clientHeight || window.innerHeight, percent);
    const previous = this.view.state.field(imageViewport);
    if (previous.width !== width || !sameImageHeightLimit(previous.limit, limit)) this.view.dispatch({ effects: setImageViewport.of({ width, limit }) });
  };
  observeViewport() {
    if (this.viewport || this.destroyed) return;
    this.viewport = this.view.dom.closest<HTMLElement>(".single-view, .flow-scroll, [data-editor-viewport]") ?? document.documentElement;
    this.resize = new ResizeObserver(this.refreshGeometry);
    this.resize.observe(this.viewport);
    this.resize.observe(this.view.contentDOM);
    const shell = this.view.dom.closest(".app-shell");
    if (shell) {
      this.preferences = new MutationObserver(this.refreshGeometry);
      this.preferences.observe(shell, { attributes: true, attributeFilter: ["style"] });
    }
    this.refreshGeometry();
  }
  update(update: ViewUpdate) {
    const assetsRefreshed = update.transactions.some(tr => tr.effects.some(effect => effect.is(setThoughtRailImageAssets)));
    // A refreshed asset list is the window's signal that storage answered again.
    // Retry earlier failures at once instead of waiting for the backoff.
    if (assetsRefreshed) for (const failure of this.failures.values()) { failure.attempts = 0; failure.due = true; }
    if (update.docChanged || assetsRefreshed) this.scan();
    if (update.startState.field(resourceSourceSelection).pointer && !update.state.field(resourceSourceSelection).pointer) {
      queueMicrotask(() => { this.refreshGeometry(); this.presentReady(); });
    }
    const beforeSources = update.startState.field(thoughtRailImagePreviewField), afterSources = update.state.field(thoughtRailImagePreviewField);
    const resized = update.docChanged && JSON.stringify(imageReferencesOf(update.startState.doc).map(ref => ref.displayWidth)) !==
      JSON.stringify(imageReferencesOf(update.state.doc).map(ref => ref.displayWidth));
    if ((resized || (!update.docChanged && !RangeSet.eq([beforeSources], [afterSources]))) &&
        !update.state.field(resourceSourceSelection).pointer) {
      this.view.dom.dispatchEvent(new CustomEvent(IMAGE_LAYOUT_START_EVENT, { bubbles: true,
        detail: { documentId: this.view.dom.dataset.editorDocumentId, changes: update.docChanged ? update.changes : undefined } }));
      queueMicrotask(() => {
        if (!this.destroyed) this.notifyMeasured();
      });
    }
  }
  scan() {
    if (this.destroyed) return;
    const assets = this.view.state.field(thoughtRailImageAssetsField);
    const references = imageReferencesOf(this.view.state.doc);
    if (references.length && !this.viewport) queueMicrotask(() => this.observeViewport());
    const missing = new Set<string>();
    for (const { assetId } of references) {
      const asset = assets.get(assetId);
      if (!asset) { missing.add(assetId); continue; }
      const key = imageKey(asset);
      if (this.pending.has(key)) continue;
      const loaded = this.view.state.field(loadedImages).get(key);
      const failure = this.failures.get(key);
      if (loaded && !(loaded.error && failure?.due)) continue;
      if (failure) failure.due = false;
      this.pending.add(key);
      void loadVaultImagePresentation(asset).then(presentation => this.finish({ key, presentation }),
        () => this.finish({ key, error: true }));
    }
    this.view.dom.dataset.imagesPending = String(this.pending.size > 0);
    // An image pasted or synced from another window can name an asset this
    // window has not listed yet. Ask the window to refresh rather than leaving
    // the preview unavailable until the next focus change.
    const missingKey = [...missing].sort().join(",");
    if (missingKey !== this.missingAssets) {
      this.missingAssets = missingKey;
      if (missing.size) this.view.dom.dispatchEvent(new CustomEvent(IMAGE_ASSETS_MISSING_EVENT, { bubbles: true, detail: { assetIds: [...missing] } }));
    }
  }
  finish(loaded: LoadedImage) {
    if (this.destroyed) return;
    if (loaded.error) this.scheduleRetry(loaded.key);
    else { clearTimeout(this.failures.get(loaded.key)?.timer); this.failures.delete(loaded.key); }
    this.ready.push(loaded);
    this.presentReady();
  }
  /** A busy window can fail a read once; retry with backoff for the editor's lifetime. */
  scheduleRetry(key: string) {
    const failure = this.failures.get(key) ?? { attempts: 0, due: false };
    this.failures.set(key, failure);
    clearTimeout(failure.timer);
    const delay = IMAGE_RETRY_DELAYS[failure.attempts];
    if (delay === undefined) return;
    failure.attempts += 1;
    failure.timer = setTimeout(() => {
      failure.timer = undefined;
      if (this.destroyed) return;
      failure.due = true;
      this.scan();
    }, delay);
  }
  presentReady() {
    // Decoding can complete during a drag. Keep the text under the pointer fixed
    // until the gesture ends, then present all completed images in one update.
    if (this.destroyed || !this.ready.length || this.view.state.field(resourceSourceSelection).pointer) return;
    const ready = this.ready.splice(0);
    for (const loaded of ready) this.pending.delete(loaded.key);
    this.view.dom.dispatchEvent(new CustomEvent(IMAGE_LAYOUT_START_EVENT, { bubbles: true }));
    this.view.dom.dataset.imagesPending = String(this.pending.size > 0);
    this.view.dispatch({ effects: ready.map(loaded => setLoadedImage.of(loaded)) });
    this.notifyMeasured();
  }
  notifyMeasured() {
    this.view.requestMeasure({ read: () => null, write: () => {
      if (!this.destroyed) this.view.dom.dispatchEvent(new CustomEvent(IMAGE_LAYOUT_EVENT, { bubbles: true }));
    } });
  }
  destroy() {
    this.destroyed = true; this.resize?.disconnect(); this.preferences?.disconnect();
    for (const failure of this.failures.values()) clearTimeout(failure.timer);
  }
});

class ImagePreviewWidget extends WidgetType {
  constructor(
    readonly assetId: string,
    readonly alt: string,
    readonly asset: ImageAsset | undefined,
    readonly from: number,
    readonly to: number,
    readonly viewport: ImageViewport,
    readonly loaded: LoadedImage | undefined,
    readonly displayWidth?: number
  ) {
    super();
  }

  eq(other: ImagePreviewWidget): boolean {
    return (
      this.assetId === other.assetId &&
      this.alt === other.alt &&
      this.asset?.sha256 === other.asset?.sha256 && this.from === other.from && this.to === other.to && this.loaded === other.loaded &&
      this.viewport === other.viewport &&
      this.displayWidth === other.displayWidth
    );
  }

  get estimatedHeight(): number {
    const size = this.loaded?.presentation ?? (this.asset && knownImageDimensions(this.asset));
    return (size ? imageDisplaySize(size, this.viewport.width, this.displayWidth, this.viewport.limit).height :
      this.asset && !this.loaded?.error ? pendingImageHeight(this.viewport.limit) : 24) + imageRowPadding(this.viewport.limit.compact);
  }

  toDOM(view: EditorView): HTMLElement {
    const block = document.createElement("div");
    block.className = "tr-image-block";
    bindResourceSourceClick(block, view, this.from, this.loaded?.presentation ? () => {
      view.dom.dispatchEvent(new CustomEvent(OPEN_IMAGE_VIEWER, { bubbles: true, detail: { ...this.loaded!.presentation!, alt: this.alt } }));
    } : undefined);
    if (!this.asset || this.loaded?.error) {
      const missing = document.createElement("div");
      missing.className = "tr-image-preview tr-image-preview--missing";
      missing.setAttribute("role", "note");
      missing.textContent = `图片暂不可用 · ${this.alt || this.assetId}`;
      missing.dataset.imageFrom = String(this.from);
      bindResourceObject(missing, view, { from: this.from, to: this.to, kind: "image" });
      block.append(missing);
      return block;
    }
    const figure = document.createElement("figure");
    figure.className = "tr-image-preview";
    figure.style.paddingBlock = (imageRowPadding(this.viewport.limit.compact) / 2) + "px";
    const asset = this.asset;
    bindResourceObject(figure, view, { from: this.from, to: this.to, kind: "image" }, undefined,
      () => copyImageAssetToClipboard(asset, { alt: this.alt, width: this.displayWidth }));
    block.append(figure);
    figure.dataset.imageFrom = String(this.from);
    const presentation = this.loaded?.presentation;
    const caption = document.createElement("figcaption");
    const size = presentation ?? knownImageDimensions(this.asset);
    if (size) {
      const width = imageDisplaySize(size, this.viewport.width, this.displayWidth, this.viewport.limit).width;
      figure.style.width = width + "px";
    }
    if (!presentation) {
      figure.style.height = this.estimatedHeight + "px";
      figure.style.overflow = "hidden";
      caption.textContent = `图片加载中 · ${this.alt || "图片"}`;
      figure.append(caption);
      return block;
    }
    figure.classList.add("tr-image-preview--loaded");
    const image = document.createElement("img");
    image.alt = this.alt;
    image.decoding = "async";
    image.draggable = false;
    image.src = presentation.url;
    image.width = presentation.width;
    image.height = presentation.height;
    figure.addEventListener("mousedown", event => event.preventDefault());
    image.addEventListener("error", () => {
      figure.classList.remove("tr-image-preview--loaded");
      figure.classList.add("tr-image-preview--missing");
      image.remove();
      caption.textContent = `图片读取失败 · ${this.alt || this.assetId}`;
    });
    const label = document.createElement("span"); label.textContent = this.alt || "图片";
    caption.append(label);
    const control = (text: string, name: string, action: () => void, disabledReason?: string) => {
      const button = document.createElement("button"); button.type = "button"; button.textContent = text;
      button.setAttribute("aria-label", name); button.title = disabledReason ?? name; button.disabled = !!disabledReason;
      button.addEventListener("click", action); caption.append(button);
    };
    const resize = (width: number | null) => {
      const change = imageWidthChange(view.state.doc.toString(), this.from, width);
      if (!change) return;
      const focused = caption.contains(document.activeElement) ? document.activeElement?.getAttribute("aria-label") : null;
      view.dispatch({ changes: change, userEvent: "input.image.resize", annotations: isolateHistory.of("full") });
      restoreImagePreviewControls(view.contentDOM.querySelector<HTMLElement>('.tr-image-preview[data-image-from="' + this.from + '"]'), focused);
    };
    // A manual width has no height bound, so "+" reaches the editor width or the picture's own pixels.
    const currentWidth = imageDisplaySize(presentation, this.viewport.width, this.displayWidth, this.viewport.limit).width;
    const maximumWidth = imageDisplaySize(presentation, this.viewport.width, MAX_IMAGE_WIDTH, this.viewport.limit).width;
    const smaller = Math.max(MIN_IMAGE_WIDTH, Math.min(Math.ceil(currentWidth) - 1, Math.round(currentWidth * .8)));
    const growStep = Math.max(Math.floor(currentWidth) + 1, Math.round(currentWidth * 1.25));
    const larger = maximumWidth - growStep < 1 ? Math.ceil(maximumWidth) : growStep;
    control("−", "缩小显示尺寸", () => resize(smaller), smaller >= currentWidth ? "已达最小预览宽度" : undefined);
    control("+", "放大显示尺寸", () => resize(larger), currentWidth >= maximumWidth ?
      (maximumWidth >= presentation.width ? "已是原图宽度" : "已达编辑区预览上限，双击可查看原图") : undefined);
    control("恢复", "恢复图片默认尺寸", () => resize(null), this.displayWidth === undefined ? "已使用默认尺寸" : undefined);
    control("源码", "编辑图片 Markdown", () => { view.dispatch({ selection: { anchor: view.state.doc.lineAt(this.from).to } }); view.focus(); });
    figure.append(image, caption);
    bindImagePreviewControls(block, figure, caption);
    return block;
  }

  destroy(dom: HTMLElement) { releaseImagePreviewControls(dom); }

  ignoreEvent(): boolean {
    return true;
  }
}

function buildPreviewDecorations(state: EditorState): DecorationSet {
  const assets = state.field(thoughtRailImageAssetsField);
  const ranges = imageReferencesOf(state.doc).flatMap(reference => {
    const asset = assets.get(reference.assetId);
    return resourceDecorations(state, reference.syntaxFrom, reference.syntaxTo,
      new ImagePreviewWidget(reference.assetId, reference.alt, asset, reference.syntaxFrom, reference.syntaxTo, state.field(imageViewport),
        asset ? state.field(loadedImages).get(imageKey(asset)) : undefined, reference.displayWidth));
  });
  return Decoration.set(ranges, true);
}

const thoughtRailImagePreviewField = StateField.define<DecorationSet>({
  create: buildPreviewDecorations,
  update(value, transaction) {
    const assetsChanged = transaction.effects.some((effect) =>
      effect.is(setThoughtRailImageAssets) || effect.is(setLoadedImage) || effect.is(setImageViewport)
    );
    return transaction.docChanged || assetsChanged || resourceSelectionLayoutChanged(transaction)
      ? buildPreviewDecorations(transaction.state)
      : value;
  },
  provide: (field) => EditorView.decorations.from(field)
});

interface ImageImportMarker {
  id: string;
  position: number;
  /** End of the selected text the images replace; the text stays until the import succeeds. */
  replaceTo?: number;
  status: "pending" | "error";
  label: string;
}

/** Text typed at either edge of the replaced passage stays outside it. */
function mapImportMarker(marker: ImageImportMarker, changes: ChangeDesc): ImageImportMarker {
  const position = changes.mapPos(marker.position, 1);
  if (marker.replaceTo === undefined) return { ...marker, position };
  const replaceTo = changes.mapPos(marker.replaceTo, -1);
  return { ...marker, position, replaceTo: replaceTo > position ? replaceTo : undefined };
}

export const beginThoughtRailImageImport = StateEffect.define<ImageImportMarker>();
export const failThoughtRailImageImport = StateEffect.define<{ id: string; label: string }>();
export const removeThoughtRailImageImport = StateEffect.define<string>();

class ImageImportStatusWidget extends WidgetType {
  constructor(readonly marker: ImageImportMarker) {
    super();
  }

  eq(other: ImageImportStatusWidget): boolean {
    return (
      this.marker.id === other.marker.id &&
      this.marker.status === other.marker.status &&
      this.marker.label === other.marker.label
    );
  }

  toDOM(): HTMLElement {
    const status = document.createElement("span");
    status.className = `tr-image-import-status is-${this.marker.status}`;
    status.setAttribute("role", this.marker.status === "error" ? "alert" : "status");
    status.textContent = this.marker.label;
    return status;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

const thoughtRailImageImportField = StateField.define<ReadonlyMap<string, ImageImportMarker>>({
  create: () => new Map(),
  update(value, transaction) {
    let next = value;
    if (transaction.docChanged && value.size > 0) {
      next = new Map(
        [...value].map(([id, marker]) => [
          id,
          mapImportMarker(marker, transaction.changes)
        ])
      );
    }
    for (const effect of transaction.effects) {
      if (effect.is(beginThoughtRailImageImport)) {
        if (next === value) next = new Map(value);
        (next as Map<string, ImageImportMarker>).set(effect.value.id, effect.value);
      } else if (effect.is(failThoughtRailImageImport)) {
        const marker = next.get(effect.value.id);
        if (!marker) continue;
        if (next === value) next = new Map(value);
        (next as Map<string, ImageImportMarker>).set(effect.value.id, {
          ...marker,
          status: "error",
          label: effect.value.label
        });
      } else if (effect.is(removeThoughtRailImageImport)) {
        if (!next.has(effect.value)) continue;
        if (next === value) next = new Map(value);
        (next as Map<string, ImageImportMarker>).delete(effect.value);
      }
    }
    return next;
  },
  provide: (field) =>
    EditorView.decorations.from(field, (markers) =>
      Decoration.set(
        [...markers.values()]
          .sort((left, right) => left.position - right.position)
          .map((marker) =>
            Decoration.widget({
              widget: new ImageImportStatusWidget(marker),
              side: 1
            }).range(marker.position)
          ),
        true
      )
    )
});

export function thoughtRailImageImportPosition(
  state: EditorState,
  importId: string
): number | null {
  return state.field(thoughtRailImageImportField).get(importId)?.position ?? null;
}

/** Where a finished import goes: the mapped insertion point and any text it replaces. */
export function thoughtRailImageImportRange(
  state: EditorState,
  importId: string
): { from: number; to: number } | null {
  const marker = state.field(thoughtRailImageImportField).get(importId);
  return marker ? { from: marker.position, to: marker.replaceTo ?? marker.position } : null;
}

export const thoughtRailImageExtensions: Extension = [
  resourceSourceSelectionExtensions,
  thoughtRailImageAssetsField,
  loadedImages,
  imageViewport,
  thoughtRailImagePreviewField,
  imageMeasurements,
  thoughtRailImageImportField
];
