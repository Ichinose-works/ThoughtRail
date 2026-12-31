import { language } from "../i18n/language";

export interface TextStatistics {
  /** What the interface calls the length of a text: characters without spaces in Chinese, words in English. */
  length: number;
  nonWhitespaceGraphemes: number;
  graphemes: number;
  lineCount: number;
  paragraphCount: number;
  utf8Bytes: number;
}
export interface TextSelectionStatistics {
  hasSelection: boolean;
  from: number;
  to: number;
  text: string;
  statistics: TextStatistics;
}

// Chinese and Japanese have no spaces between words, so each of their characters counts as one.
const WORDS = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|(?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])[\p{L}\p{N}\p{M}]|['’._-](?=[\p{L}\p{N}]))+/gu;
export const countWords = (text: string): number => text.match(WORDS)?.length ?? 0;

let graphemeSegmenter: Intl.Segmenter | null | undefined;

function activeGraphemeSegmenter(): Intl.Segmenter | null {
  if (graphemeSegmenter !== undefined) return graphemeSegmenter;
  graphemeSegmenter = typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter("zh-CN", { granularity: "grapheme" })
    : null;
  return graphemeSegmenter;
}

function codePoint(character: string): number {
  return character.codePointAt(0) ?? 0;
}

function isRegionalIndicator(character: string): boolean {
  const value = codePoint(character);
  return value >= 0x1f1e6 && value <= 0x1f1ff;
}

function joinsPreviousGrapheme(character: string, previousCharacter: string): boolean {
  const value = codePoint(character);
  return (
    character === "\u200d" ||
    previousCharacter === "\u200d" ||
    /^\p{Mark}$/u.test(character) ||
    value === 0xfe0e ||
    value === 0xfe0f ||
    (value >= 0xe0100 && value <= 0xe01ef) ||
    (value >= 0x1f3fb && value <= 0x1f3ff) ||
    (character === "\n" && previousCharacter === "\r")
  );
}

function fallbackGraphemes(text: string): string[] {
  const clusters: string[] = [];
  let regionalIndicatorRun = 0;
  for (const character of text) {
    const previousCluster = clusters.at(-1) ?? "";
    const previousCharacter = [...previousCluster].at(-1) ?? "";
    const joinsRegionalPair = isRegionalIndicator(character) && regionalIndicatorRun % 2 === 1;
    if (previousCluster && (joinsPreviousGrapheme(character, previousCharacter) || joinsRegionalPair)) {
      clusters[clusters.length - 1] += character;
    } else {
      clusters.push(character);
    }
    regionalIndicatorRun = isRegionalIndicator(character) ? regionalIndicatorRun + 1 : 0;
  }
  return clusters;
}

function graphemes(text: string): string[] {
  const segmenter = activeGraphemeSegmenter();
  return segmenter
    ? [...segmenter.segment(text)].map((entry) => entry.segment)
    : fallbackGraphemes(text);
}

function normalizedLines(text: string): string[] {
  if (!text) return [];
  return text.replace(/\r\n?/gu, "\n").split("\n");
}

export function calculateTextStatistics(text: string): TextStatistics {
  const clusters = graphemes(text);
  const lines = normalizedLines(text);
  let paragraphCount = 0;
  let inParagraph = false;
  for (const line of lines) {
    if (line.trim()) {
      if (!inParagraph) paragraphCount += 1;
      inParagraph = true;
    } else {
      inParagraph = false;
    }
  }
  const nonWhitespaceGraphemes = clusters.filter((cluster) => !/^\s+$/u.test(cluster)).length;
  return {
    length: language === "en" ? countWords(text) : nonWhitespaceGraphemes,
    nonWhitespaceGraphemes,
    graphemes: clusters.length,
    lineCount: lines.length,
    paragraphCount,
    utf8Bytes: new TextEncoder().encode(text).length
  };
}

export function calculateSelectionStatistics(
  text: string,
  anchor: number,
  head: number
): TextSelectionStatistics {
  const safeAnchor = Math.max(0, Math.min(text.length, Number.isFinite(anchor) ? anchor : 0));
  const safeHead = Math.max(0, Math.min(text.length, Number.isFinite(head) ? head : 0));
  const from = Math.min(safeAnchor, safeHead);
  const to = Math.max(safeAnchor, safeHead);
  const selectedText = text.slice(from, to);
  return {
    hasSelection: from !== to,
    from,
    to,
    text: selectedText,
    statistics: calculateTextStatistics(selectedText)
  };
}

export function formatByteSize(bytes: number): string {
  if (bytes < 1_024) return `${bytes.toLocaleString()} B`;
  if (bytes < 1_048_576) return `${(bytes / 1_024).toFixed(bytes < 10_240 ? 1 : 0)} KB`;
  return `${(bytes / 1_048_576).toFixed(2)} MB`;
}
