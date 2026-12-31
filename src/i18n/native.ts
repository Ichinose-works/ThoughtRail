import native from "./en.native.json?raw";
import { language } from "./language";
import { fill, parseMessage } from "./runtime";

/*
 * The desktop side reports problems in Chinese, with values already filled in. This finds the message
 * a text was made from, so those values can go into the English one.
 */
interface Pattern { start: string; literal: number; matcher: RegExp; english: string }

const catalog: Record<string, string> = language === "en" ? JSON.parse(native) : {};
const CHINESE = /[\p{Script=Han}\u3001-\u3011\uff01-\uff5e]/u;
let patterns: Pattern[] | undefined;

function compile(): Pattern[] {
  return Object.entries(catalog).flatMap(([message, english]) => {
    const parts = parseMessage(message), literals = parts.filter(part => typeof part === "string");
    // Without words of its own, such as "{0}：{1}", a message would match nearly everything.
    if (literals.length === parts.length || !literals.some(part => /\p{Script=Han}/u.test(part))) return [];
    return [{
      start: typeof parts[0] === "string" ? parts[0] : "", literal: literals.join("").length, english,
      matcher: new RegExp(`^${parts.map(part => typeof part === "string" ? part.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&") : "([^]*?)").join("")}$`, "u")
    }];
  }).sort((left, right) => right.literal - left.literal);
}

export function translateNative(text: string): string {
  if (language === "zh-Hans" || !CHINESE.test(text)) return text;
  if (Object.hasOwn(catalog, text)) return catalog[text];
  for (const { start, matcher, english } of patterns ??= compile()) {
    const values = text.startsWith(start) && matcher.exec(text)?.slice(1);
    // A value is usually another problem or a term. Names the writer chose stand in “quotes” and stay as they are.
    if (values) return fill(english, values.map((value, index) => english.includes(`“{${index}}”`) ? value : translateNative(value))).join("");
  }
  // Several problems joined, or the name of a file or window followed by its problem.
  for (const [mark, joined] of [["；", "; "], ["：", ": "]]) {
    const at = text.indexOf(mark);
    if (at < 0) continue;
    const head = text.slice(0, at), tail = text.slice(at + 1).trimStart();
    const shownHead = mark === "；" ? translateNative(head) : head, shownTail = translateNative(tail);
    if (shownHead !== head || shownTail !== tail) return shownHead + joined + shownTail;
  }
  return text;
}
