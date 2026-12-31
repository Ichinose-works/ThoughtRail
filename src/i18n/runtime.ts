import { createElement, Fragment, type ReactNode } from "react";
import { language } from "./language";
import english from "./en.json?raw";

/*
 * Interface text is written in Chinese in the source. scripts/i18n/transform.mjs wraps it in these
 * calls at build time, with the Chinese text as the key. `{0}` stands for the first inserted value,
 * `{0|page|pages}` picks a word by whether that value is 1.
 */
type Part = string | number | { index: number; one: string; many: string };

const catalog: Record<string, string> | null = language === "en" ? JSON.parse(english) : null;
const parsed = new Map<string, Part[]>();

export function parseMessage(message: string): Part[] {
  let parts = parsed.get(message);
  if (!parts) {
    parts = [];
    let end = 0;
    for (const match of message.matchAll(/\{(\d+)(?:\|([^|{}]*)\|([^|{}]*))?\}/g)) {
      if (match.index > end) parts.push(message.slice(end, match.index));
      parts.push(match[2] === undefined ? Number(match[1]) : { index: Number(match[1]), one: match[2], many: match[3] });
      end = match.index + match[0].length;
    }
    if (end < message.length) parts.push(message.slice(end));
    parsed.set(message, parts);
  }
  return parts;
}

export const fill = <T,>(message: string, values: readonly T[]): Array<T | string> => parseMessage(message).map(part =>
  typeof part === "string" ? part : typeof part === "number" ? values[part]
    : String(values[part.index]) === "1" ? part.one : part.many);

export function t(message: string, ...values: unknown[]): string {
  const text = catalog?.[message] ?? message;
  return values.length ? fill(text, values).map(String).join("") : text;
}

/** The Chinese an English message without values came from. */
export const sourceOf = (english: string): string | undefined =>
  catalog ? Object.keys(catalog).find(message => catalog[message] === english) : undefined;

/** Text of a JSX element whose sentence also holds expressions or nested elements. */
export function tx(message: string, ...values: ReactNode[]): ReactNode {
  return createElement(Fragment, null, ...fill<ReactNode>(catalog?.[message] ?? message, values));
}

/** Marks Chinese that is data, such as a stored value, so it is never translated. */
export const untranslated = <const T extends string>(value: T): T => value;
