import { mixColors, themeContrastRatio, themeCssVariables, validThemePreferences, type ThemePreferences } from "./themePreferences";
import type { PictureColors } from "./pictureColors";

/** What importing a picture yields; the file itself stays in the app's own folder. */
export interface BackdropPicture extends PictureColors {
  image: string;
  /** Width over height. */
  ratio: number;
}

/** Filling crops what hangs over; the others show all of the picture and leave plain page around it or repeat it. */
export type BackdropFit = "fill" | "whole" | "tile";

export interface BackdropPreferences extends BackdropPicture {
  on: boolean;
  /** How much of the picture shows beside the text, in percent. */
  strength: number;
  /** Lays paper under the text as soon as the picture would make it hard to read. */
  paper: boolean;
  sidebar: boolean;
  /** How far the information line, dialogs, history and the bin join in, in percent. Zero keeps them plain. */
  surfaces: number;
  fit: BackdropFit;
  /** Framing: percent as in `background-position`, and a factor over the size `fit` gives. */
  x: number;
  y: number;
  zoom: number;
  /** The colours worn with the picture, kept while a built-in theme is on. */
  colors?: ThemePreferences;
}

export const BACKDROP_KEY = "thoughtrail.backdrop.v1";
export const MAX_BACKDROP_ZOOM = 3;
export const MIN_BACKDROP_RATIO = 0.05;
/** The factor each choice starts with, and the smallest it allows. */
export const BACKDROP_FITS: Record<BackdropFit, { zoom: number; least: number }> = {
  fill: { zoom: 1, least: 1 },
  whole: { zoom: 1, least: 0.2 },
  tile: { zoom: 0.35, least: 0.1 }
};
export const DEFAULT_BACKDROP_CHOICES = { on: true, strength: 55, paper: true, sidebar: true, surfaces: 0, fit: "fill" as BackdropFit, x: 50, y: 50, zoom: 1 };

const between = (value: unknown, low: number, high: number) => typeof value === "number" && value >= low && value <= high;

export function parseBackdrop(raw: string | null): BackdropPreferences | null {
  if (!raw) return null;
  try {
    // Pictures chosen before there was a choice filled the window.
    const value = { fit: "fill", ...JSON.parse(raw) } as BackdropPreferences;
    const valid = /^[0-9a-f]{64}$/u.test(value.image) && between(value.ratio, MIN_BACKDROP_RATIO, 1 / MIN_BACKDROP_RATIO) &&
      between(value.strength, 0, 100) && between(value.surfaces, 0, 100) && between(value.x, 0, 100) && between(value.y, 0, 100) &&
      Object.hasOwn(BACKDROP_FITS, value.fit) && between(value.zoom, BACKDROP_FITS[value.fit].least, MAX_BACKDROP_ZOOM) &&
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

/** Places the picture in a window of these CSS lengths. A picture that ends at the directory has only the rest of it. */
export function backdropPlacement({ fit, ratio, zoom, x, y, sidebar }: BackdropPreferences, width: string, height: string, directory: string): Record<string, string> {
  const left = sidebar ? "0px" : directory, room = `(${width} - ${left})`;
  const across = `${fit === "fill" ? "max" : "min"}(${room}, ${height} * ${ratio}) * ${zoom}`;
  return {
    // Both lengths: the reduced copy is rounded to whole pixels, so its own ratio is slightly off for a long picture.
    "--backdrop-size": `calc(${across}) calc(${across} / ${ratio})`,
    "--backdrop-position": `calc(${left} + (${room} - ${across}) * ${x / 100}) calc((${height} - ${across} / ${ratio}) * ${y / 100})`,
    "--backdrop-repeat": fit === "tile" ? "repeat" : "no-repeat"
  };
}

export function backdropCssVariables(preferences: BackdropPreferences, theme: ThemePreferences, url: string): Record<string, string> {
  const colors = themeCssVariables(theme);
  const showing = preferences.strength / 100;
  const underText = readableShare(preferences.tones, theme.editorBackground, [[colors["--body-color"], 7], [colors["--text-secondary"], 4.5]]);
  const underNames = readableShare(preferences.tones, theme.sidebarBackground, [[colors["--sidebar-text"], 7], [colors["--sidebar-muted"], 4.5]]);
  // The paper covers whatever the page already lets through beyond the readable share.
  const throughPaper = !preferences.paper || showing <= underText ? 1 : underText / showing;
  return {
    "--backdrop-image": `url("${url}")`,
    ...backdropPlacement(preferences, "100vw", "100vh", "var(--directory)"),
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
