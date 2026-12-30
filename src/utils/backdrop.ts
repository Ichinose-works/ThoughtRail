import { mixColors, themeContrastRatio, themeCssVariables, validThemePreferences, type ThemePreferences } from "./themePreferences";
import type { PictureColors } from "./pictureColors";

/** What importing a picture yields; the file itself stays in the app's own folder. */
export interface BackdropPicture extends PictureColors {
  image: string;
  /** Width over height. */
  ratio: number;
}

export interface BackdropPreferences extends BackdropPicture {
  on: boolean;
  /** How much of the picture shows beside the text, in percent. */
  strength: number;
  /** Lays paper under the text as soon as the picture would make it hard to read. */
  paper: boolean;
  sidebar: boolean;
  /** How far the information line, dialogs, history and the bin join in, in percent. Zero keeps them plain. */
  surfaces: number;
  /** Framing: percent as in `background-position`, and a factor over the size that just covers the window. */
  x: number;
  y: number;
  zoom: number;
  /** The colours worn with the picture, kept while a built-in theme is on. */
  colors?: ThemePreferences;
}

export const BACKDROP_KEY = "thoughtrail.backdrop.v1";
export const MAX_BACKDROP_ZOOM = 3;
export const MIN_BACKDROP_RATIO = 0.05;
export const DEFAULT_BACKDROP_CHOICES = { on: true, strength: 55, paper: true, sidebar: true, surfaces: 0, x: 50, y: 50, zoom: 1 };

const between = (value: unknown, low: number, high: number) => typeof value === "number" && value >= low && value <= high;

export function parseBackdrop(raw: string | null): BackdropPreferences | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as BackdropPreferences;
    const valid = /^[0-9a-f]{64}$/u.test(value.image) && between(value.ratio, MIN_BACKDROP_RATIO, 1 / MIN_BACKDROP_RATIO) &&
      between(value.strength, 0, 100) && between(value.surfaces, 0, 100) && between(value.x, 0, 100) && between(value.y, 0, 100) && between(value.zoom, 1, MAX_BACKDROP_ZOOM) &&
      [value.on, value.paper, value.sidebar].every(item => typeof item === "boolean") &&
      value.tones.length === 2 && value.tones.every(tone => /^#[0-9a-f]{6}$/u.test(tone)) &&
      value.palettes.length > 0 && value.palettes.every(validThemePreferences) && (value.colors === undefined || validThemePreferences(value.colors));
    return valid ? value : null;
  } catch {
    return null;
  }
}

export function loadBackdrop(): BackdropPreferences | null {
  try { return parseBackdrop(window.localStorage.getItem(BACKDROP_KEY)); } catch { return null; }
}

export function persistBackdrop(preferences: BackdropPreferences | null): void {
  try {
    if (preferences) window.localStorage.setItem(BACKDROP_KEY, JSON.stringify(preferences));
    else window.localStorage.removeItem(BACKDROP_KEY);
  } catch {
    // Like the theme colours, it must never interfere with editing or saving.
  }
}

/** The most of the picture that may show through `tint` with every text colour still at its contrast. */
export function readableShare(tones: readonly string[], tint: string, texts: readonly (readonly [color: string, contrast: number])[]): number {
  for (let share = 100; share > 0; share -= 1) {
    const grounds = tones.map(tone => mixColors(tint, tone, share / 100));
    if (grounds.every(ground => texts.every(([color, contrast]) => themeContrastRatio(color, ground) >= contrast))) return share / 100;
  }
  return 0;
}

const veil = (color: string, showing: number) => `color-mix(in srgb, ${color} ${Math.round((1 - showing) * 1000) / 10}%, transparent)`;

/** `width` and `height` are CSS lengths of the box the picture has to cover. */
export const backdropSize = ({ ratio, zoom }: Pick<BackdropPreferences, "ratio" | "zoom">, width: string, height: string) =>
  `calc(max(${width}, ${height} * ${ratio}) * ${zoom})`;

export function backdropCssVariables(preferences: BackdropPreferences, theme: ThemePreferences, url: string): Record<string, string> {
  const colors = themeCssVariables(theme);
  const showing = preferences.strength / 100;
  const underText = readableShare(preferences.tones, theme.editorBackground, [[colors["--body-color"], 7], [colors["--text-secondary"], 4.5]]);
  const underNames = readableShare(preferences.tones, theme.sidebarBackground, [[colors["--sidebar-text"], 7], [colors["--sidebar-muted"], 4.5]]);
  // The paper covers whatever the page already lets through beyond the readable share.
  const throughPaper = !preferences.paper || showing <= underText ? 1 : underText / showing;
  return {
    "--backdrop-image": `url("${url}")`,
    "--backdrop-position": `${preferences.x}% ${preferences.y}%`,
    "--backdrop-size": backdropSize(preferences, "100vw", "100vh"),
    "--backdrop-page": veil(theme.editorBackground, showing),
    "--backdrop-paper": veil(theme.editorBackground, throughPaper),
    // Page and paper in one, for dialogs and pages whose text stays protected whatever the choice for the page.
    "--backdrop-sheet": veil(theme.editorBackground, Math.min(showing, underText) * preferences.surfaces / 100),
    "--backdrop-cover": veil(theme.editorBackground, preferences.surfaces / 100),
    "--backdrop-raised": `${100 - 0.7 * preferences.surfaces}%`,
    // Names are always protected; at low settings the darker column needs twice as much to look alike.
    "--backdrop-sidebar": preferences.sidebar ? veil(theme.sidebarBackground, Math.min(showing * 2, underNames)) : theme.sidebarBackground
  };
}
