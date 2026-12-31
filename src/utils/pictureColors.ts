import { relativeLuminance, themePreferencesEqual, toHex, type RgbColor, type ThemePreferences } from "./themePreferences";

/** OKLCH: equal steps look equal, so one lightness suits every hue. */
interface Tone { l: number; c: number; h: number }
interface Cluster extends Tone { weight: number }
type Lab = [number, number, number];

export interface PictureColors {
  /** Ready-made themes: an accent that stands out, one that blends in, and a dark page. */
  palettes: ThemePreferences[];
  /** Its darkest and lightest tone, leaving out the last percent at both ends. */
  tones: [string, string];
}

const linear = (channel: number) => {
  const value = channel / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
};
const encoded = (value: number) => 255 * (value <= 0.0031308 ? 12.92 * value : 1.055 * value ** (1 / 2.4) - 0.055);

function toLab({ red, green, blue }: RgbColor): Lab {
  const r = linear(red), g = linear(green), b = linear(blue);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
  ];
}

const toTone = ([l, a, b]: Lab): Tone => ({ l, c: Math.hypot(a, b), h: Math.atan2(b, a) });

/** Keeps lightness and hue and gives up saturation until the colour exists on a screen. */
function hex(lightness: number, chroma: number, hue: number): string {
  for (let c = chroma; ; c = Math.max(0, c - 0.004)) {
    const a = c * Math.cos(hue), b = c * Math.sin(hue);
    const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
    const color = {
      red: encoded(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
      green: encoded(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
      blue: encoded(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)
    };
    const channels = Object.values(color);
    if (c === 0 || channels.every(channel => channel >= 0 && channel <= 255)) return toHex(color);
  }
}

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
const hueGap = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
const most = <T>(items: T[], score: (item: T) => number) => items.reduce((best, item) => score(item) > score(best) ? item : best);
/** Hue counts for more than lightness, so a shaded blue stays with the blues. */
const distance = (a: Lab, b: Lab) => 0.6 * (a[0] - b[0]) ** 2 + 3 * (a[1] - b[1]) ** 2 + 3 * (a[2] - b[2]) ** 2;

function clusters(points: Lab[]): Cluster[] {
  const centres = [points[0]];
  while (centres.length < 7) centres.push(most(points, point => Math.min(...centres.map(centre => distance(centre, point)))));
  let counts: number[] = [];
  for (let round = 0; round < 12; round += 1) {
    const sums = centres.map(() => [0, 0, 0]);
    counts = centres.map(() => 0);
    for (const point of points) {
      let nearest = 0;
      for (let index = 1; index < centres.length; index += 1) {
        if (distance(centres[index], point) < distance(centres[nearest], point)) nearest = index;
      }
      counts[nearest] += 1;
      point.forEach((value, axis) => { sums[nearest][axis] += value; });
    }
    sums.forEach((sum, index) => { if (counts[index]) centres[index] = sum.map(value => value / counts[index]) as Lab; });
  }
  return centres.map((centre, index) => ({ ...toTone(centre), weight: counts[index] / points.length }))
    .filter(cluster => cluster.weight > 0);
}

/** A moon or a seal is what one remembers of a picture, yet too small to form a cluster. */
function spark(points: Lab[], main: number): Tone | null {
  const vivid = points.map(toTone).filter(({ l, c, h }) => l > 0.3 && l < 0.9 && c > 0.045 && hueGap(h, main) > 0.45);
  const bins = Array.from({ length: 24 }, (): Tone[] => []);
  for (const tone of vivid) bins[Math.floor((tone.h + Math.PI) / (2 * Math.PI) * 24) % 24].push(tone);
  const strongest = most(bins, bin => bin.reduce((sum, tone) => sum + tone.c ** 2, 0)).sort((a, b) => b.c - a.c);
  if (strongest.length < Math.max(3, points.length * 0.0006)) return null;
  const top = strongest.slice(0, Math.max(3, strongest.length >> 2));
  const mean = (key: keyof Tone) => top.reduce((sum, tone) => sum + tone[key], 0) / top.length;
  return { l: mean("l"), c: mean("c"), h: mean("h") };
}

/** Reads a small copy of the picture, given as RGBA bytes. */
export function pictureColors(rgba: Uint8ClampedArray): PictureColors {
  const pixels = Array.from({ length: rgba.length >> 2 }, (_, index): RgbColor =>
    ({ red: rgba[index * 4], green: rgba[index * 4 + 1], blue: rgba[index * 4 + 2] }));
  const points = pixels.map(toLab), all = clusters(points);
  const coloured = all.filter(({ c }) => c > 0.015), pool = coloured.length ? coloured : all;
  const main = most(pool, ({ c, weight }) => weight * Math.min(c, 0.1));
  const large = all.filter(({ weight }) => weight > 0.04);
  const light = most(large, ({ l }) => l), dark = most(large, ({ l }) => -l);
  const shade = dark.c > 0.02 ? dark.h : main.h, paper = light.c > 0.012 ? light.h : main.h;
  const accent = spark(points, main.h) ?? most(pool, ({ c, h, weight }) => c * weight ** 0.22 * (0.35 + hueGap(h, main.h)));
  const blended = most(pool, ({ c, weight }) => c * weight ** 0.22);
  // A grey picture gets a grey accent rather than a colour that is not in it.
  const accentChroma = ({ c }: Tone) => c > 0.015 ? clamp(c * 1.15, 0.075, 0.15) : c;
  const bright = (tone: Tone): ThemePreferences => ({
    accentColor: hex(clamp(tone.l, 0.52, 0.66), accentChroma(tone), tone.h),
    sidebarBackground: hex(0.27, Math.min(dark.c, 0.04), shade),
    editorBackground: hex(0.978, Math.min(light.c * 0.35, 0.014), paper),
    bodyColor: hex(0.27, Math.min(dark.c, 0.02), shade),
    selectionBackground: hex(0.885, Math.min(main.c, 0.04), main.h)
  });
  const palettes = [bright(accent), bright(blended), {
    accentColor: hex(0.75, accentChroma(accent), accent.h),
    sidebarBackground: hex(0.22, Math.min(dark.c, 0.04), shade),
    editorBackground: hex(0.255, Math.min(dark.c * 0.7, 0.03), shade),
    bodyColor: hex(0.9, Math.min(light.c, 0.012), paper),
    selectionBackground: hex(0.4, Math.min(main.c, 0.05), main.h)
  }];
  const byLight = pixels.map(toHex).map(color => ({ color, light: relativeLuminance(color) })).sort((a, b) => a.light - b.light);
  const at = (share: number) => byLight[Math.floor((byLight.length - 1) * share)].color;
  return {
    palettes: palettes.filter((palette, index) => palettes.findIndex(other => themePreferencesEqual(other, palette)) === index),
    tones: [at(0.01), at(0.99)]
  };
}
