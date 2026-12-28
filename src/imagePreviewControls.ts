// The preview may be only a few pixels wide. Keep the whole row traversable
// after the image is entered, without opening tools on every empty row hover.
const controls = new WeakMap<HTMLElement, { show: () => void; hide: () => void }>();
let dismissActive: (() => void) | undefined;

export function bindImagePreviewControls(block: HTMLElement, figure: HTMLElement, caption: HTMLElement) {
  let owner: HTMLElement | undefined;
  const place = () => {
    if (!owner) return;
    const pane = owner.getBoundingClientRect(), row = block.getBoundingClientRect(), frame = figure.getBoundingClientRect();
    const image = figure.querySelector("img")?.getBoundingClientRect() ?? frame;
    const left = Math.max(0, row.left, pane.left + owner.clientLeft);
    const right = Math.min(window.innerWidth, row.right, pane.left + owner.clientLeft + owner.clientWidth);
    const top = Math.max(0, pane.top + owner.clientTop);
    const bottom = Math.min(window.innerHeight, pane.top + owner.clientTop + owner.clientHeight);
    if (right <= left || bottom <= top) return;
    caption.style.maxWidth = Math.min(300, right - left) + "px";
    caption.classList.toggle("tr-image-tools--compact", right - left < 240 || image.width < 165);
    const width = caption.offsetWidth, height = caption.offsetHeight;
    const beside = image.width < 165 && image.right + width <= right;
    let x = beside ? image.right : image.left;
    let y = beside ? image.top : image.bottom - height - 4;
    // If the picture is shorter than the controls, keep its surface clickable.
    if (!beside && image.height < height + 16) {
      y = image.bottom + height <= bottom ? image.bottom : image.top - height;
    }
    x = Math.max(left, Math.min(x, right - width));
    y = Math.max(top, Math.min(y, bottom - height));
    caption.style.left = (x - frame.left) + "px";
    caption.style.top = (y - frame.top) + "px";
  };
  const hide = () => {
    block.classList.remove("tr-image-tools-open");
    owner?.removeEventListener("scroll", scroll);
    if (dismissActive === hide) dismissActive = undefined;
    owner = undefined;
  };
  const scroll = () => {
    if (figure.contains(document.activeElement)) place();
    else hide();
  };
  const show = () => {
    if (!owner) {
      dismissActive?.(); dismissActive = hide;
      owner = block.closest<HTMLElement>(".single-view, .flow-scroll, [data-editor-viewport]") ?? document.documentElement;
      owner.addEventListener("scroll", scroll, { passive: true });
    }
    place(); block.classList.add("tr-image-tools-open");
  };
  // Scroll can place an unrelated image under a stationary pointer. Show its
  // controls only on a real pointer movement or keyboard focus.
  figure.addEventListener("pointermove", () => { if (!owner) show(); });
  figure.addEventListener("focusin", show);
  block.addEventListener("pointerleave", () => { if (!figure.contains(document.activeElement)) hide(); });
  figure.addEventListener("focusout", event => {
    if (!figure.contains(event.relatedTarget as Node | null) && !block.matches(":hover")) hide();
  });
  caption.dataset.imageTools = "";
  controls.set(figure, { show, hide });
}

/** Sizing rewrites one Markdown occurrence and CodeMirror replaces its widget. */
export function restoreImagePreviewControls(figure: HTMLElement | null, focusedLabel?: string | null) {
  if (!figure) return;
  controls.get(figure)?.show();
  if (focusedLabel) {
    const buttons = [...figure.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
    (buttons.find(button => button.getAttribute("aria-label") === focusedLabel) ?? buttons[0] ?? figure).focus({ preventScroll: true });
  }
}

export function releaseImagePreviewControls(block: HTMLElement) {
  const figure = block.querySelector<HTMLElement>(".tr-image-preview");
  if (figure) controls.get(figure)?.hide();
}
