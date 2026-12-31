export type ThemePresetId = "prototype-b" | "warm-paper" | "mist";

export interface ThemePreferences {
  accentColor: string;
  sidebarBackground: string;
  editorBackground: string;
  bodyColor: string;
  selectionBackground: string;
}

export interface ThemeSemanticRoles {
  accentStrong: string;
  accentContrast: string;
  accentBorder: string;
  accentFill: string;
  accentFillContrast: string;
  accentSoft: string;
  canvas: string;
  toolbarBackground: string;
  surfacePrimary: string;
  surfaceSecondary: string;
  surfaceSunken: string;
  surfaceRaised: string;
  textPrimary: string;
  textSecondary: string;
  textFaint: string;
  border: string;
  borderStrong: string;
  hoverBackground: string;
  controlActiveBackground: string;
  sidebarPanel: string;
  sidebarBorder: string;
  sidebarMuted: string;
  sidebarText: string;
  sidebarAccent: string;
  sidebarHoverBackground: string;
  folderFocusBackground: string;
  activeDocumentBackground: string;
  multiSelectBackground: string;
  keyboardFocus: string;
  success: string;
  successBackground: string;
  warning: string;
  warningBackground: string;
  danger: string;
  dangerBackground: string;
}

interface PreferenceStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface RgbColor {
  red: number;
  green: number;
  blue: number;
}

export const THEME_PREFERENCES_KEY = "thoughtrail.theme.v1";
export const THEME_MINIMUM_TEXT_CONTRAST = 4.5;
export const SIDEBAR_TEXT_COLOR = "#f1f2f6";

export const THEME_PRESETS: ReadonlyArray<{
  id: ThemePresetId;
  label: string;
  description: string;
  colors: Readonly<ThemePreferences>;
  roles: Readonly<ThemeSemanticRoles>;
}> = [
  {
    id: "prototype-b",
    label: "深蓝轨道",
    description: "深色侧栏配浅色稿面，橙色只标当前与重点",
    colors: {
      accentColor: "#df7c20",
      sidebarBackground: "#252936",
      editorBackground: "#fafafb",
      bodyColor: "#252731",
      selectionBackground: "#d7deec"
    },
    roles: {
      accentStrong: "#a25200",
      accentContrast: "#17191f",
      accentBorder: "#ddaa75",
      accentFill: "#b45a0f",
      accentFillContrast: "#ffffff",
      accentSoft: "#fff1e2",
      canvas: "#e8e9ed",
      toolbarBackground: "#f7f7f9",
      surfacePrimary: "#fafafb",
      surfaceSecondary: "#f7f7f9",
      surfaceSunken: "#e8e9ed",
      surfaceRaised: "#ffffff",
      textPrimary: "#252731",
      textSecondary: "#686c78",
      textFaint: "#6f7380",
      border: "#d7d9df",
      borderStrong: "#cdd0d8",
      hoverBackground: "#e9eaf0",
      controlActiveBackground: "#fff5e9",
      sidebarPanel: "#313645",
      sidebarBorder: "#424757",
      sidebarMuted: "#aeb3c1",
      sidebarText: "#f1f2f6",
      sidebarAccent: "#ffb052",
      sidebarHoverBackground: "#313645",
      folderFocusBackground: "#3b4152",
      activeDocumentBackground: "#343947",
      multiSelectBackground: "#454955",
      keyboardFocus: "#d98a3d",
      success: "#347365",
      successBackground: "#eaf4ef",
      warning: "#9a6119",
      warningBackground: "#fff7e8",
      danger: "#b33b35",
      dangerBackground: "#fff1ef"
    }
  },
  {
    id: "warm-paper",
    label: "暖纸",
    description: "略暖的纸张底色，适合较长时间阅读",
    colors: {
      accentColor: "#bd6d2d",
      sidebarBackground: "#2d2a2d",
      editorBackground: "#fffaf2",
      bodyColor: "#302a26",
      selectionBackground: "#ead8bd"
    },
    roles: {
      accentStrong: "#925018",
      accentContrast: "#17191f",
      accentBorder: "#c89467",
      accentFill: "#a9581d",
      accentFillContrast: "#ffffff",
      accentSoft: "#f8e9dc",
      canvas: "#eee8df",
      toolbarBackground: "#faf4eb",
      surfacePrimary: "#fffaf2",
      surfaceSecondary: "#faf4eb",
      surfaceSunken: "#eee8df",
      surfaceRaised: "#fffdf9",
      textPrimary: "#302a26",
      textSecondary: "#6c625a",
      textFaint: "#7a6f66",
      border: "#ded4c8",
      borderStrong: "#cbbdad",
      hoverBackground: "#f0e5d8",
      controlActiveBackground: "#f6e6d5",
      sidebarPanel: "#373238",
      sidebarBorder: "#4b454b",
      sidebarMuted: "#bbb1b8",
      sidebarText: "#f3eff2",
      sidebarAccent: "#e8a064",
      sidebarHoverBackground: "#39343a",
      folderFocusBackground: "#454047",
      activeDocumentBackground: "#37343a",
      multiSelectBackground: "#4a4549",
      keyboardFocus: "#e3a66e",
      success: "#3d7460",
      successBackground: "#edf5ef",
      warning: "#8b5b25",
      warningBackground: "#fff5e7",
      danger: "#a34740",
      dangerBackground: "#fff0ed"
    }
  },
  {
    id: "mist",
    label: "雾蓝",
    description: "偏冷的中性蓝灰，保持安静但不降低辨识度",
    colors: {
      accentColor: "#527b86",
      sidebarBackground: "#222b33",
      editorBackground: "#f6f9fa",
      bodyColor: "#26343a",
      selectionBackground: "#cfe0e5"
    },
    roles: {
      accentStrong: "#476f78",
      accentContrast: "#ffffff",
      accentBorder: "#8ab0b8",
      accentFill: "#4c747f",
      accentFillContrast: "#ffffff",
      accentSoft: "#e5f0f2",
      canvas: "#e5ecef",
      toolbarBackground: "#f1f6f7",
      surfacePrimary: "#f6f9fa",
      surfaceSecondary: "#f1f6f7",
      surfaceSunken: "#e5ecef",
      surfaceRaised: "#fbfdfe",
      textPrimary: "#26343a",
      textSecondary: "#5d6d73",
      textFaint: "#647379",
      border: "#cedade",
      borderStrong: "#b8c8cd",
      hoverBackground: "#e6eff2",
      controlActiveBackground: "#e7f1f3",
      sidebarPanel: "#2c363f",
      sidebarBorder: "#3e4a54",
      sidebarMuted: "#aab8c0",
      sidebarText: "#f0f4f6",
      sidebarAccent: "#7fb2bd",
      sidebarHoverBackground: "#2d3841",
      folderFocusBackground: "#37434d",
      activeDocumentBackground: "#2c3740",
      multiSelectBackground: "#3d4a52",
      keyboardFocus: "#79a9b3",
      success: "#337165",
      successBackground: "#e7f4f0",
      warning: "#8a642b",
      warningBackground: "#fff7e8",
      danger: "#a34740",
      dangerBackground: "#fff0ee"
    }
  }
];

export const DEFAULT_THEME_PREFERENCES: Readonly<ThemePreferences> =
  THEME_PRESETS[0].colors;

function parseHexColor(value: string): RgbColor | null {
  if (!/^#[0-9a-f]{6}$/iu.test(value)) return null;
  return {
    red: Number.parseInt(value.slice(1, 3), 16),
    green: Number.parseInt(value.slice(3, 5), 16),
    blue: Number.parseInt(value.slice(5, 7), 16)
  };
}

export function toHex(color: RgbColor): string {
  const channel = (value: number) => Math.round(value).toString(16).padStart(2, "0");
  return `#${channel(color.red)}${channel(color.green)}${channel(color.blue)}`;
}

export function mixColors(first: string, second: string, secondWeight: number): string {
  const left = parseHexColor(first);
  const right = parseHexColor(second);
  if (!left || !right) return first;
  const weight = Math.max(0, Math.min(1, secondWeight));
  return toHex({
    red: left.red * (1 - weight) + right.red * weight,
    green: left.green * (1 - weight) + right.green * weight,
    blue: left.blue * (1 - weight) + right.blue * weight
  });
}

export function relativeLuminance(color: string): number {
  const rgb = parseHexColor(color);
  if (!rgb) return 0;
  const convert = (channel: number) => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * convert(rgb.red) + 0.7152 * convert(rgb.green) + 0.0722 * convert(rgb.blue);
}

export function themeContrastRatio(first: string, second: string): number {
  const lighter = Math.max(relativeLuminance(first), relativeLuminance(second));
  const darker = Math.min(relativeLuminance(first), relativeLuminance(second));
  return (lighter + 0.05) / (darker + 0.05);
}

function readableAccent(accent: string, background: string): string {
  if (themeContrastRatio(accent, background) >= THEME_MINIMUM_TEXT_CONTRAST) return accent;
  const target = relativeLuminance(background) > 0.45 ? "#17191f" : "#ffffff";
  for (let step = 1; step <= 10; step += 1) {
    const candidate = mixColors(accent, target, step / 10);
    if (themeContrastRatio(candidate, background) >= THEME_MINIMUM_TEXT_CONTRAST) {
      return candidate;
    }
  }
  return target;
}

function contrastForeground(background: string): string {
  return themeContrastRatio("#ffffff", background) >= themeContrastRatio("#17191f", background)
    ? "#ffffff"
    : "#17191f";
}

function readableMuted(
  foreground: string,
  background: string,
  preferredBackgroundWeight: number,
  minimumContrast = THEME_MINIMUM_TEXT_CONTRAST
): string {
  for (let step = preferredBackgroundWeight; step >= 0; step -= 0.05) {
    const candidate = mixColors(foreground, background, step);
    if (themeContrastRatio(candidate, background) >= minimumContrast) return candidate;
  }
  return foreground;
}

export function validateThemePreferences(preferences: ThemePreferences): string[] {
  const colors = Object.values(preferences);
  if (colors.some((color) => parseHexColor(color) === null)) {
    return ["主题颜色必须使用完整的六位十六进制颜色。"];
  }
  const issues: string[] = [];
  if (themeContrastRatio(preferences.bodyColor, preferences.editorBackground) < THEME_MINIMUM_TEXT_CONTRAST) {
    issues.push("正文与编辑区背景的对比度不足 4.5:1。");
  }
  if (themeContrastRatio(preferences.bodyColor, preferences.selectionBackground) < THEME_MINIMUM_TEXT_CONTRAST) {
    issues.push("正文与选中背景的对比度不足 4.5:1。");
  }
  if (themeContrastRatio(SIDEBAR_TEXT_COLOR, preferences.sidebarBackground) < THEME_MINIMUM_TEXT_CONTRAST) {
    issues.push("侧栏文字与侧栏背景的对比度不足 4.5:1。");
  }
  return issues;
}

export function validThemePreferences(value: unknown): value is ThemePreferences {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<ThemePreferences>;
  return typeof candidate.accentColor === "string" &&
    typeof candidate.sidebarBackground === "string" &&
    typeof candidate.editorBackground === "string" &&
    typeof candidate.bodyColor === "string" &&
    typeof candidate.selectionBackground === "string" &&
    validateThemePreferences(candidate as ThemePreferences).length === 0;
}

export function parseThemePreferences(raw: string | null): ThemePreferences {
  if (!raw) return { ...DEFAULT_THEME_PREFERENCES };
  try {
    const candidate = JSON.parse(raw) as unknown;
    return validThemePreferences(candidate)
      ? { ...candidate }
      : { ...DEFAULT_THEME_PREFERENCES };
  } catch {
    return { ...DEFAULT_THEME_PREFERENCES };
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

export function loadThemePreferences(
  storage: Pick<PreferenceStorage, "getItem"> | null = browserStorage()
): ThemePreferences {
  if (!storage) return { ...DEFAULT_THEME_PREFERENCES };
  try {
    return parseThemePreferences(storage.getItem(THEME_PREFERENCES_KEY));
  } catch {
    return { ...DEFAULT_THEME_PREFERENCES };
  }
}

export function themePreferencesFromStorageChange(
  key: string | null,
  newValue: string | null
): ThemePreferences | null {
  if (key !== THEME_PREFERENCES_KEY || newValue === null) return null;
  return parseThemePreferences(newValue);
}

export function persistThemePreferences(
  preferences: ThemePreferences,
  storage: PreferenceStorage | null = browserStorage()
): void {
  if (!storage || validateThemePreferences(preferences).length > 0) return;
  try {
    storage.setItem(THEME_PREFERENCES_KEY, JSON.stringify(preferences));
  } catch {
    // Theme preferences must never interfere with editing or saving.
  }
}

export function themePreferencesEqual(
  first: ThemePreferences,
  second: ThemePreferences
): boolean {
  return first.accentColor === second.accentColor &&
    first.sidebarBackground === second.sidebarBackground &&
    first.editorBackground === second.editorBackground &&
    first.bodyColor === second.bodyColor &&
    first.selectionBackground === second.selectionBackground;
}

export function matchingThemePreset(preferences: ThemePreferences): ThemePresetId | null {
  return THEME_PRESETS.find((preset) => themePreferencesEqual(preset.colors, preferences))?.id ?? null;
}

/** Light text on a dark page, where raised surfaces are lighter than what they lie on. */
export function isDarkTheme({ bodyColor, editorBackground }: ThemePreferences): boolean {
  return relativeLuminance(bodyColor) > relativeLuminance(editorBackground);
}

function deriveCustomThemeRoles(preferences: ThemePreferences): ThemeSemanticRoles {
  const background = preferences.editorBackground;
  const body = preferences.bodyColor;
  const sidebar = preferences.sidebarBackground;
  const dark = isDarkTheme(preferences);
  const raised = mixColors(background, "#ffffff", dark ? 0.1 : 0.025);
  // Quiet text also stands on raised surfaces, which in a dark theme leave it less contrast than the page.
  const quietGround = dark ? raised : background;
  const status = (color: string, softBackground: string) => {
    const ground = dark ? mixColors(background, color, 0.24) : softBackground;
    return [dark ? readableAccent(color, ground) : color, ground] as const;
  };
  const [success, successBackground] = status("#347365", "#eaf4ef");
  const [warning, warningBackground] = status("#9a6119", "#fff7e8");
  const [danger, dangerBackground] = status("#b33b35", "#fff1ef");
  return {
    accentStrong: readableAccent(preferences.accentColor, quietGround),
    accentContrast: contrastForeground(preferences.accentColor),
    accentBorder: mixColors(background, preferences.accentColor, 0.58),
    accentFill: preferences.accentColor,
    accentFillContrast: contrastForeground(preferences.accentColor),
    accentSoft: mixColors(background, preferences.accentColor, 0.08),
    canvas: mixColors(background, body, 0.08),
    toolbarBackground: mixColors(background, body, 0.025),
    surfacePrimary: background,
    surfaceSecondary: mixColors(background, body, 0.025),
    surfaceSunken: mixColors(background, body, 0.08),
    surfaceRaised: raised,
    textPrimary: body,
    textSecondary: readableMuted(body, quietGround, 0.32),
    textFaint: readableMuted(body, quietGround, 0.48, 3),
    border: mixColors(background, body, 0.18),
    borderStrong: mixColors(background, body, 0.26),
    hoverBackground: mixColors(background, body, 0.065),
    controlActiveBackground: mixColors(background, preferences.selectionBackground, 0.72),
    sidebarPanel: mixColors(sidebar, SIDEBAR_TEXT_COLOR, 0.055),
    sidebarBorder: mixColors(sidebar, SIDEBAR_TEXT_COLOR, 0.16),
    sidebarMuted: mixColors(sidebar, SIDEBAR_TEXT_COLOR, 0.66),
    sidebarText: SIDEBAR_TEXT_COLOR,
    sidebarAccent: readableAccent(preferences.accentColor, sidebar),
    sidebarHoverBackground: mixColors(sidebar, SIDEBAR_TEXT_COLOR, 0.055),
    folderFocusBackground: mixColors(sidebar, SIDEBAR_TEXT_COLOR, 0.12),
    activeDocumentBackground: mixColors(sidebar, SIDEBAR_TEXT_COLOR, 0.065),
    multiSelectBackground: mixColors(sidebar, preferences.selectionBackground, 0.18),
    keyboardFocus: readableAccent(preferences.accentColor, sidebar),
    success,
    successBackground,
    warning,
    warningBackground,
    danger,
    dangerBackground
  };
}

export function themeCssVariables(preferences: ThemePreferences): Record<string, string> {
  const preset = THEME_PRESETS.find((candidate) => themePreferencesEqual(candidate.colors, preferences));
  const roles = preset?.roles ?? deriveCustomThemeRoles(preferences);
  return {
    "--theme-scheme": isDarkTheme(preferences) ? "dark" : "light",
    "--caret": isDarkTheme(preferences) ? preferences.bodyColor : "#000000",
    "--comment": isDarkTheme(preferences) ? readableAccent("#2f8a55", preferences.editorBackground) : "#2f8a55",
    "--accent": preferences.accentColor,
    "--accent-strong": roles.accentStrong,
    "--accent-contrast": roles.accentContrast,
    "--accent-border": roles.accentBorder,
    "--accent-fill": roles.accentFill,
    "--accent-fill-contrast": roles.accentFillContrast,
    "--accent-soft": roles.accentSoft,
    "--amber": preferences.accentColor,
    "--sidebar": preferences.sidebarBackground,
    "--sidebar-strong": roles.folderFocusBackground,
    "--sidebar-panel": roles.sidebarPanel,
    "--folder-marker-lightness": themeContrastRatio("#ffffff", preferences.sidebarBackground) >= 7 ? "66%" : "42%",
    "--sidebar-border": roles.sidebarBorder,
    // Two dark columns side by side need a light edge; a dark one would vanish.
    "--sidebar-edge": isDarkTheme(preferences) ? roles.sidebarBorder : mixColors(preferences.sidebarBackground, "#000000", 0.18),
    "--sidebar-muted": roles.sidebarMuted,
    "--sidebar-text": roles.sidebarText,
    "--sidebar-accent": roles.sidebarAccent,
    "--sidebar-hover-background": roles.sidebarHoverBackground,
    "--folder-focus-background": roles.folderFocusBackground,
    "--active-document-background": roles.activeDocumentBackground,
    "--multi-select-background": roles.multiSelectBackground,
    "--keyboard-focus": roles.keyboardFocus,
    "--editor-background": preferences.editorBackground,
    "--editor-canvas": roles.canvas,
    "--body-color": preferences.bodyColor,
    "--body-muted": roles.textSecondary,
    "--selection": preferences.selectionBackground,
    "--paper": roles.surfacePrimary,
    "--canvas": roles.canvas,
    "--ink": roles.textPrimary,
    "--muted": roles.textSecondary,
    "--faint": roles.textFaint,
    "--line": roles.border,
    "--surface-primary": roles.surfacePrimary,
    "--surface-secondary": roles.surfaceSecondary,
    "--surface-sunken": roles.surfaceSunken,
    "--surface-raised": roles.surfaceRaised,
    "--text-primary": roles.textPrimary,
    "--text-secondary": roles.textSecondary,
    "--text-faint": roles.textFaint,
    "--border": roles.border,
    "--border-strong": roles.borderStrong,
    "--hover-background": roles.hoverBackground,
    "--control-active-background": roles.controlActiveBackground,
    "--toolbar-background": roles.toolbarBackground,
    "--toolbar-text": roles.textSecondary,
    "--dialog-background": roles.surfacePrimary,
    "--dialog-text": roles.textPrimary,
    "--success": roles.success,
    "--success-background": roles.successBackground,
    "--warning": roles.warning,
    "--warning-background": roles.warningBackground,
    "--danger": roles.danger,
    "--danger-background": roles.dangerBackground
  };
}
