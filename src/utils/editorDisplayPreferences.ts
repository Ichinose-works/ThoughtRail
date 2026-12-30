import { DEFAULT_IMAGE_HEIGHT_PERCENT, MIN_IMAGE_HEIGHT_PERCENT } from "./imageDimensions";

export type EditorFontFamily = "system" | "serif" | "monospace" | "custom";
export type TitleFontFamily = "serif" | "system" | "body" | "custom";
export const TITLE_FONT_SIZES = [20, 24, 28, 32, 36, 40] as const;
type TitleFontSize = "auto" | typeof TITLE_FONT_SIZES[number];
export type FlowOverviewMode = "compressed" | "proportional";
/** Tools that can sit on the toolbar, in every view. */
export const QUICK_TOOLBAR_ITEMS = [
  { id: "sidebar", label: "目录" }, { id: "view", label: "一图流" },
  { id: "transfer", label: "导出" }, { id: "history", label: "历史" },
  { id: "organize", label: "标签与关系" },
  { id: "navigation", label: "返回与前进" }, { id: "more", label: "关闭全部窗口" }, { id: "ai", label: "AI" },
  { id: "pair", label: "拼接两篇" }, { id: "sideDrafts", label: "侧稿" }
] as const;
/** Defaults of earlier versions. Left as they were, they follow the present default instead. */
const EARLIER_DEFAULTS_HIDDEN = [["more", "pair"], ["transfer", "more", "pair"], ["transfer", "history", "organize", "more", "pair"],
  ["view", "transfer", "history", "organize", "more", "pair"]];
const TOOLBAR_REVISION = 3;
export type QuickToolbarItem = typeof QUICK_TOOLBAR_ITEMS[number]["id"];

export interface EditorDisplayPreferences {
  quickIdeaMode: boolean;
  quickIdeaTitleVisible: boolean;
  quickIdeaTopDividerVisible: boolean;
  collapseOnLocate?: boolean;
  newWindowSidebarHidden?: boolean;
  createOutsideResolved?: boolean;
  autoDraftTitles?: boolean;
  showDraftTitles?: boolean;
  multiTabEnabled: boolean;
  /** Each flow keeps a tab of its own until closed. Without it the toolbar's switch goes back and forth in place. */
  flowTabsEnabled?: boolean;
  autoDiscardClearedDrafts: boolean;
  temporaryDraftIndicator?: boolean;
  sidebarSingleClickOpens?: boolean;
  showAiTitleOrigin?: boolean;
  alwaysShowDocumentPath?: boolean;
  highlightMatchingSelection?: boolean;
  autoCompletion?: boolean;
  convertMarkdownExtensions?: boolean;
  /** Manuscripts show the passages set aside in side drafts, faintly. */
  showSetAside?: boolean;
  exportSetAside?: boolean;
  wordCountVisible?: boolean;
  flowOverviewMode?: FlowOverviewMode;
  fontScale: number;
  lineHeightScale?: number;
  imagePreviewHeightPercent?: number;
  imagePreviewHeightMode?: "compact" | "percent";
  letterSpacing?: number;
  fontFamily: EditorFontFamily;
  customFontName?: string;
  titleFontFamily?: TitleFontFamily;
  titleCustomFontName?: string;
  titleFontSize?: TitleFontSize;
  titleDividerVisible?: boolean;
  quickToolbarHidden?: QuickToolbarItem[];
  /** Set once the hidden tools were chosen for the toolbar all views share. */
  /** Which default the hidden tools were last weighed against. */
  toolbarRevision?: number;
}

interface PreferenceStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const EDITOR_DISPLAY_PREFERENCES_KEY = "thoughtrail.editor-display.v2";
export const PREVIOUS_EDITOR_DISPLAY_PREFERENCES_KEY = "thoughtrail.editor-display.v1";

export const EDITOR_FONT_SCALE_OPTIONS = [0.8, 0.9, 1, 1.1, 1.25, 1.4, 1.6] as const;

export function stepEditorFontScale(current: number, direction: -1 | 1): number {
  const exactIndex = EDITOR_FONT_SCALE_OPTIONS.findIndex(
    (option) => Math.abs(option - current) < 0.001
  );
  const nearestIndex = exactIndex >= 0
    ? exactIndex
    : EDITOR_FONT_SCALE_OPTIONS.reduce((bestIndex, option, index) =>
        Math.abs(option - current) < Math.abs(EDITOR_FONT_SCALE_OPTIONS[bestIndex] - current)
          ? index
          : bestIndex,
      0);
  const nextIndex = Math.max(
    0,
    Math.min(EDITOR_FONT_SCALE_OPTIONS.length - 1, nearestIndex + direction)
  );
  return EDITOR_FONT_SCALE_OPTIONS[nextIndex];
}

export const EDITOR_FONT_FAMILIES: ReadonlyArray<{
  value: EditorFontFamily;
  label: string;
  description: string;
  css: string;
}> = [
  {
    value: "system",
    label: "系统无衬线",
    description: "清晰直接，适合快速记录",
    css: '"Segoe UI", "Microsoft YaHei UI", "Yu Gothic UI", system-ui, sans-serif'
  },
  {
    value: "serif",
    label: "衬线阅读",
    description: "接近宋体与明朝体的长文阅读感",
    css: '"Noto Serif SC", "Noto Serif CJK SC", "Source Han Serif SC", "Songti SC", SimSun, "Yu Mincho", serif'
  },
  {
    value: "monospace",
    label: "等宽",
    description: "每个字符占位稳定，便于逐行核对",
    css: '"Cascadia Mono", Consolas, "Microsoft YaHei UI", "Yu Gothic UI", monospace'
  },
  { value: "custom", label: "自定义本机字体", description: "填写已安装字体名称；不可用时回退到系统正文", css: 'system-ui, sans-serif' }
];

export const DEFAULT_EDITOR_DISPLAY_PREFERENCES: Readonly<EditorDisplayPreferences> = {
  quickIdeaMode: false,
  quickIdeaTitleVisible: true,
  quickIdeaTopDividerVisible: true,
  collapseOnLocate: false,
  newWindowSidebarHidden: false,
  createOutsideResolved: false,
  autoDraftTitles: false,
  showDraftTitles: false,
  multiTabEnabled: true,
  flowTabsEnabled: false,
  autoDiscardClearedDrafts: true,
  temporaryDraftIndicator: true,
  sidebarSingleClickOpens: true,
  showAiTitleOrigin: false,
  alwaysShowDocumentPath: false,
  highlightMatchingSelection: false,
  autoCompletion: true,
  convertMarkdownExtensions: true,
  showSetAside: false,
  exportSetAside: false,
  wordCountVisible: true,
  flowOverviewMode: "compressed",
  fontScale: 1,
  lineHeightScale: 1,
  imagePreviewHeightPercent: DEFAULT_IMAGE_HEIGHT_PERCENT,
  imagePreviewHeightMode: "compact",
  letterSpacing: 0,
  fontFamily: "system",
  customFontName: "",
  titleFontFamily: "serif",
  titleCustomFontName: "",
  titleFontSize: "auto",
  titleDividerVisible: true,
  quickToolbarHidden: ["transfer", "history", "organize", "more", "pair"],
  toolbarRevision: TOOLBAR_REVISION
};

function parseHiddenTools(value: unknown, revision: unknown): QuickToolbarItem[] | undefined {
  if (!Array.isArray(value)) return DEFAULT_EDITOR_DISPLAY_PREFERENCES.quickToolbarHidden;
  const hidden = QUICK_TOOLBAR_ITEMS.filter(({ id }) => value.includes(id)).map(({ id }) => id);
  const untouched = revision !== TOOLBAR_REVISION && EARLIER_DEFAULTS_HIDDEN.some(earlier => hidden.length === earlier.length && earlier.every(id => value.includes(id)));
  return untouched ? DEFAULT_EDITOR_DISPLAY_PREFERENCES.quickToolbarHidden : hidden;
}

function validFontScale(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) &&
    EDITOR_FONT_SCALE_OPTIONS.some((option) => Math.abs(option - value) < 0.001);
}

function displayNumber(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max
    ? Math.round(value * 100) / 100 : fallback;
}

function validFontFamily(value: unknown): value is EditorFontFamily {
  return value === "system" || value === "serif" || value === "monospace" || value === "custom";
}

/** Earlier versions saved 33 even when the slider was never touched. Keep it as the last custom value. */
export function customImagePreviewPercent(preferences: Partial<EditorDisplayPreferences>): number | undefined {
  const percent = displayNumber(preferences.imagePreviewHeightPercent, MIN_IMAGE_HEIGHT_PERCENT, 100, DEFAULT_IMAGE_HEIGHT_PERCENT);
  if (preferences.imagePreviewHeightMode === "compact") return undefined;
  return preferences.imagePreviewHeightMode === "percent" || percent !== DEFAULT_IMAGE_HEIGHT_PERCENT ? percent : undefined;
}

export function validCustomFontName(value: unknown): string {
  return typeof value === "string" && value.length <= 128 && !/[\u0000-\u001f\u007f]/u.test(value) ? value.trim() : "";
}

export function parseEditorDisplayPreferences(raw: string | null): EditorDisplayPreferences {
  if (!raw || raw.length > 16_384) return { ...DEFAULT_EDITOR_DISPLAY_PREFERENCES };
  try {
    const candidate = JSON.parse(raw) as Partial<EditorDisplayPreferences> | null;
    if (!candidate || typeof candidate !== "object") {
      return { ...DEFAULT_EDITOR_DISPLAY_PREFERENCES };
    }
    return {
      lineHeightScale: displayNumber(candidate.lineHeightScale, 0.8, 1.6, 1),
      imagePreviewHeightPercent: displayNumber(candidate.imagePreviewHeightPercent, MIN_IMAGE_HEIGHT_PERCENT, 100, DEFAULT_IMAGE_HEIGHT_PERCENT),
      imagePreviewHeightMode: customImagePreviewPercent(candidate) === undefined ? "compact" : "percent",
      letterSpacing: displayNumber(candidate.letterSpacing, -0.04, 0.2, 0),
      customFontName: validCustomFontName(candidate.customFontName),
      titleFontFamily: candidate.titleFontFamily === "system" || candidate.titleFontFamily === "body" || candidate.titleFontFamily === "custom"
        ? candidate.titleFontFamily : "serif",
      titleCustomFontName: validCustomFontName(candidate.titleCustomFontName),
      titleFontSize: TITLE_FONT_SIZES.find(size => size === candidate.titleFontSize) ?? "auto",
      titleDividerVisible: candidate.titleDividerVisible !== false,
      quickToolbarHidden: parseHiddenTools(candidate.quickToolbarHidden, candidate.toolbarRevision),
      toolbarRevision: TOOLBAR_REVISION,
      quickIdeaMode:
        typeof candidate.quickIdeaMode === "boolean"
          ? candidate.quickIdeaMode
          : DEFAULT_EDITOR_DISPLAY_PREFERENCES.quickIdeaMode,
      quickIdeaTitleVisible:
        typeof candidate.quickIdeaTitleVisible === "boolean"
          ? candidate.quickIdeaTitleVisible
          : DEFAULT_EDITOR_DISPLAY_PREFERENCES.quickIdeaTitleVisible,
      quickIdeaTopDividerVisible:
        typeof candidate.quickIdeaTopDividerVisible === "boolean"
          ? candidate.quickIdeaTopDividerVisible
          : DEFAULT_EDITOR_DISPLAY_PREFERENCES.quickIdeaTopDividerVisible,
      collapseOnLocate: candidate.collapseOnLocate === true,
      newWindowSidebarHidden: candidate.newWindowSidebarHidden === true,
      createOutsideResolved: candidate.createOutsideResolved === true,
      autoDraftTitles: candidate.autoDraftTitles === true,
      showDraftTitles: candidate.showDraftTitles === true,
      multiTabEnabled:
        typeof candidate.multiTabEnabled === "boolean"
          ? candidate.multiTabEnabled
          : DEFAULT_EDITOR_DISPLAY_PREFERENCES.multiTabEnabled,
      flowTabsEnabled: candidate.flowTabsEnabled === true,
      autoDiscardClearedDrafts:
        typeof candidate.autoDiscardClearedDrafts === "boolean"
          ? candidate.autoDiscardClearedDrafts
          : DEFAULT_EDITOR_DISPLAY_PREFERENCES.autoDiscardClearedDrafts,
      temporaryDraftIndicator: typeof candidate.temporaryDraftIndicator === "boolean" ? candidate.temporaryDraftIndicator : true,
      sidebarSingleClickOpens: typeof candidate.sidebarSingleClickOpens === "boolean" ? candidate.sidebarSingleClickOpens : true,
      showAiTitleOrigin: candidate.showAiTitleOrigin === true,
      alwaysShowDocumentPath: candidate.alwaysShowDocumentPath === true,
      wordCountVisible: typeof candidate.wordCountVisible === "boolean" ? candidate.wordCountVisible : true,
      flowOverviewMode: candidate.flowOverviewMode === "proportional" ? "proportional" : "compressed",
      highlightMatchingSelection: typeof candidate.highlightMatchingSelection === "boolean" ? candidate.highlightMatchingSelection : false,
      autoCompletion: candidate.autoCompletion !== false,
      convertMarkdownExtensions: candidate.convertMarkdownExtensions !== false,
      showSetAside: candidate.showSetAside === true,
      exportSetAside: candidate.exportSetAside === true,
      fontScale: validFontScale(candidate.fontScale)
        ? candidate.fontScale
        : DEFAULT_EDITOR_DISPLAY_PREFERENCES.fontScale,
      fontFamily: validFontFamily(candidate.fontFamily)
        ? candidate.fontFamily
        : DEFAULT_EDITOR_DISPLAY_PREFERENCES.fontFamily
    };
  } catch {
    return { ...DEFAULT_EDITOR_DISPLAY_PREFERENCES };
  }
}

function browserStorage(): PreferenceStorage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function loadEditorDisplayPreferences(
  storage: PreferenceStorage | null = browserStorage(),
  inherited?: EditorDisplayPreferences
): EditorDisplayPreferences {
  if (!storage) return { ...DEFAULT_EDITOR_DISPLAY_PREFERENCES };
  try {
    const current = storage.getItem(EDITOR_DISPLAY_PREFERENCES_KEY);
    const previous = current === null
      ? storage.getItem(PREVIOUS_EDITOR_DISPLAY_PREFERENCES_KEY)
      : null;
    return current === null && previous === null && inherited ? inherited : parseEditorDisplayPreferences(current ?? previous);
  } catch {
    return { ...DEFAULT_EDITOR_DISPLAY_PREFERENCES };
  }
}

export function editorFontFamilyCss(fontFamily: EditorFontFamily, customFontName?: string): string {
  const name = validCustomFontName(customFontName);
  if (fontFamily === "custom") {
    // A single quoted CSS family, never raw CSS or a download source.
    return (name ? `"${name.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}", ` : "") + EDITOR_FONT_FAMILIES[0].css;
  }
  return EDITOR_FONT_FAMILIES.find((option) => option.value === fontFamily)?.css ??
    EDITOR_FONT_FAMILIES[0].css;
}

export function editorDisplayCssVariables(
  preferences: EditorDisplayPreferences
): Record<string, string> {
  const titleFamily = preferences.titleFontFamily ?? "serif";
  return {
    ...(titleFamily !== "serif" && {
      "--manuscript-title-family": titleFamily === "body" ? "var(--editor-font-family)"
        : editorFontFamilyCss(titleFamily, preferences.titleCustomFontName)
    }),
    ...(typeof preferences.titleFontSize === "number" && { "--manuscript-title-size": `${preferences.titleFontSize}px` }),
    ...(preferences.titleDividerVisible === false && { "--manuscript-title-rule": "0px" }),
    "--editor-font-size": `${Math.round(16 * preferences.fontScale * 100) / 100}px`,
    "--editor-line-height-scale": String(displayNumber(preferences.lineHeightScale, 0.8, 1.6, 1)),
    "--editor-image-height-percent": String(customImagePreviewPercent(preferences) ?? "compact"),
    "--editor-letter-spacing": `${displayNumber(preferences.letterSpacing, -0.04, 0.2, 0)}em`,
    "--editor-font-family": editorFontFamilyCss(preferences.fontFamily, preferences.customFontName)
  };
}

export function persistEditorDisplayPreferences(
  preferences: EditorDisplayPreferences,
  storage: PreferenceStorage | null = browserStorage()
): void {
  if (!storage) return;
  try {
    storage.setItem(EDITOR_DISPLAY_PREFERENCES_KEY, JSON.stringify(preferences));
  } catch {
    // Display preferences must never interfere with editing or saving.
  }
}
