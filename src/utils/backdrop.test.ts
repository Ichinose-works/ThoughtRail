import { describe, expect, it } from "vitest";
import { DEFAULT_BACKDROP_CHOICES, backdropCssVariables, backdropPlacement, parseBackdrop, type BackdropPreferences } from "./backdrop";
import { pictureColors } from "./pictureColors";
import { DEFAULT_THEME_PREFERENCES, isDarkTheme, mixColors, themeContrastRatio, themeCssVariables, validateThemePreferences } from "./themePreferences";

/** A deterministic picture: broad noise around a few colours. */
function picture(colors: number[][], spread = 24) {
  let seed = 7;
  const noise = () => { seed = seed * 16807 % 2147483647; return (seed / 2147483647 - 0.5) * 2 * spread; };
  return new Uint8ClampedArray(Array.from({ length: 1500 }, (_, index) => {
    const color = colors[Math.floor(index * colors.length / 1500)];
    return [...color.map(channel => channel + noise()), 255];
  }).flat());
}
const PICTURES = {
  print: picture([[205, 187, 158], [236, 220, 192], [36, 54, 79], [64, 87, 110]]),
  night: picture([[82, 85, 74], [98, 102, 91], [30, 34, 28]]),
  neon: picture([[255, 0, 200], [0, 255, 60], [20, 0, 255]]),
  black: picture([[0, 0, 0]], 0),
  grey: picture([[20, 20, 20], [128, 128, 128], [240, 240, 240]], 0)
};
const shown = (value: string) => 1 - Number(/ ([\d.]+)%/u.exec(value)![1]) / 100;
const preferences = (rgba: Uint8ClampedArray, changes: Partial<BackdropPreferences> = {}): BackdropPreferences =>
  ({ ...DEFAULT_BACKDROP_CHOICES, ...pictureColors(rgba), image: "a".repeat(64), ratio: 1.5, ...changes });

describe("a picture behind the page", () => {
  it.each(Object.entries(PICTURES))("offers readable themes and keeps text readable on the paper and in the directory: %s", (_, rgba) => {
    for (const strength of [5, 55, 100]) {
      const backdrop = preferences(rgba, { strength, surfaces: 100 });
      expect(backdrop.palettes.some(isDarkTheme) && backdrop.palettes.some(palette => !isDarkTheme(palette))).toBe(true);
      for (const theme of [...backdrop.palettes, DEFAULT_THEME_PREFERENCES]) {
        expect(validateThemePreferences(theme)).toEqual([]);
        const colors = themeCssVariables(theme), layers = backdropCssVariables(backdrop, theme, "blob:x");
        for (const tone of backdrop.tones) {
          const page = mixColors(theme.editorBackground, tone, shown(layers["--backdrop-page"]));
          const paper = mixColors(theme.editorBackground, page, shown(layers["--backdrop-paper"]));
          // Rounding a colour to eight bits may cost a little.
          expect(themeContrastRatio(colors["--body-color"], paper)).toBeGreaterThan(6.8);
          expect(themeContrastRatio(colors["--caret"], paper)).toBeGreaterThan(6.8);
          expect(themeContrastRatio(colors["--text-secondary"], paper)).toBeGreaterThan(4.4);
          const directory = mixColors(theme.sidebarBackground, tone, shown(layers["--backdrop-sidebar"]));
          expect(themeContrastRatio(colors["--sidebar-muted"], directory)).toBeGreaterThan(4.4);
          const dialog = mixColors(theme.editorBackground, tone, shown(layers["--backdrop-sheet"]));
          expect(themeContrastRatio(colors["--text-secondary"], dialog)).toBeGreaterThan(4.4);
        }
      }
    }
  });

  it("shows the chosen strength everywhere once the paper is off, and leaves the directory plain on request", () => {
    const backdrop = preferences(PICTURES.print, { strength: 80, paper: false, sidebar: false });
    const layers = backdropCssVariables(backdrop, backdrop.palettes[0], "blob:x");
    expect(shown(layers["--backdrop-page"])).toBeCloseTo(0.8);
    expect(shown(layers["--backdrop-paper"])).toBe(1);
    expect(layers["--backdrop-sidebar"]).toBe(backdrop.palettes[0].sidebarBackground);
  });

  it("places the picture in what the directory leaves of the window", () => {
    // The stylesheet does this arithmetic; here plain numbers stand in for its lengths.
    const placed = (changes: Partial<BackdropPreferences>) => {
      const { "--backdrop-size": size, "--backdrop-position": position } =
        backdropPlacement(preferences(PICTURES.print, { ratio: 0.5, ...changes }), "1600", "900", "300");
      const number = (css: string) => Function("max", "min", `return ${css.replaceAll("calc", "").replaceAll("0px", "0")}`)(Math.max, Math.min) as number;
      const [[left, top], [width, height]] = [position, size].map(pair => pair.split(/ (?=calc)/u).map(number));
      return { left, top, right: left + width, bottom: top + height };
    };
    expect(placed({ fit: "fill", sidebar: false })).toEqual({ left: 300, top: -850, right: 1600, bottom: 1750 });
    expect(placed({ fit: "fill", sidebar: true, y: 100 })).toEqual({ left: 0, top: -2300, right: 1600, bottom: 900 });
    expect(placed({ fit: "whole", sidebar: false, x: 0 })).toEqual({ left: 300, top: 0, right: 750, bottom: 900 });
    expect(placed({ fit: "whole", sidebar: true, x: 100 })).toEqual({ left: 1150, top: 0, right: 1600, bottom: 900 });
  });

  it("finds a small striking colour, and invents none for a grey picture", () => {
    const night = PICTURES.night.slice();
    for (let index = 0; index < 12; index += 1) night.set([214, 120, 40], index * 4 * 100);
    const [red, , blue] = [1, 3, 5].map(at => Number.parseInt(pictureColors(night).palettes[0].accentColor.slice(at, at + 2), 16));
    expect(red - blue).toBeGreaterThan(80);
    const grey = pictureColors(PICTURES.grey).palettes[0].accentColor;
    expect(grey.slice(1, 3)).toBe(grey.slice(3, 5));
  });

  it("restores saved choices and ignores damaged ones", () => {
    const saved = preferences(PICTURES.print, { colors: DEFAULT_THEME_PREFERENCES, on: false });
    expect(parseBackdrop(JSON.stringify(saved))).toEqual(saved);
    // Saved by 0.2.2, before there was a choice.
    expect(parseBackdrop(JSON.stringify({ ...saved, fit: undefined }))).toEqual({ ...saved, fit: "fill" });
    for (const damage of [{ image: "../x" }, { strength: 101 }, { zoom: 0 }, { fit: "toString" }, { paper: undefined }, { surfaces: -1 }, { palettes: [{}] }, { tones: ["red"] }]) {
      expect(parseBackdrop(JSON.stringify({ ...saved, ...damage }))).toBeNull();
    }
    expect(parseBackdrop("{")).toBeNull();
  });
});
