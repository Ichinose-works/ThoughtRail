import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { CHINESE, transform, translates } from "./transform.mjs";

export const ROOT = resolve(import.meta.dirname, "../..");

const files = (folder, pattern) => readdirSync(join(ROOT, folder), { recursive: true, withFileTypes: true })
  .filter(entry => entry.isFile() && pattern.test(entry.name)).map(entry => join(entry.parentPath, entry.name)).sort();
const name = file => relative(ROOT, file).replaceAll("\\", "/");

/** Every message the interface can show, with the places that use it. */
export function interfaceMessages() {
  const found = new Map();
  for (const file of files("src", /\.tsx?$/)) if (translates(file)) {
    for (const { text, line } of transform(readFileSync(file, "utf8"), file)?.messages ?? []) {
      found.set(text, [...found.get(text) ?? [], `${name(file)}:${line}`]);
    }
  }
  return found;
}

/** String literals of Rust code outside comments and `#[cfg(test)]` items. */
function rustStrings(code) {
  const strings = [];
  // Both arguments of `language::pick` are already written out.
  code = code.replace(/\bpick\(\s*(?:format!\(\s*)?"(?:[^"\\]|\\[\s\S])*"/g, text => text.replace(/[^\n]/g, " "));
  const token = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|b?r(#*)"([\s\S]*?)"\1|b?"((?:[^"\\]|\\[\s\S])*)"|b?'(?:[^'\\\n]|\\[^\n]{1,9}?)'|#\[cfg\((?:all\()?test\b[^\]]*\]|[{};]/g;
  let depth = 0, skipped = null, pending = false;
  for (let match = token.exec(code); match; match = token.exec(code)) {
    const [all, , raw, plain] = match;
    if (all.startsWith("#[cfg")) pending ||= skipped === null;
    else if (all === "{") { if (pending) { skipped = depth; pending = false; } depth++; }
    else if (all === "}") { depth--; if (skipped === depth) skipped = null; }
    else if (all === ";") pending = false;
    else if (skipped === null && !pending && (raw ?? plain) !== undefined) {
      const text = raw ?? plain.replace(/\\(?:\r?\n\s*|u\{([\da-f]+)\}|([\s\S]))/gi, (_, code, char) =>
        code ? String.fromCodePoint(parseInt(code, 16)) : char ? ({ n: "\n", t: "\t", r: "\r", 0: "\0" })[char] ?? char : "");
      if (CHINESE.test(text)) strings.push({ text, line: code.slice(0, match.index).split("\n").length });
    }
  }
  return strings;
}

/** Files whose Chinese is written next to its English, or never leaves the desktop side. */
const NATIVE_SKIPPED = /manual_acceptance|_tests?\.rs$|\/tests?\.rs$|_contract\.rs$|\/bin\/|\/language\.rs$|\/ai\/prompts\.rs$/;
/** Stored values, and words looked for in other text. */
const NATIVE_DATA = new Set(["未分类", "独立原创故事", "二次创作", "续作", "灵感碎片", "资料", "已有正式 AI 任务", "黑洞", "見出し", "超时", "冲突", "权限", "磁盘",
  "数据库", "无标题 ", "无标题 {0}", "无法复制", "当前 Ollama 地址只支持", "Ollama 地址不能包含", "Ollama 地址应填写", "模型向量维度已经变化", "拒绝访问",
  "标题：{0}\n类型：{1}\n系列：{2}\n标签：{3}\n正文片段：\n", "人工验收功能只能编入隔离的开发构建", "〔私密引用〕", "未整理"]);

/** `{name}` and `{}` become numbered places, as in the interface messages. */
function nativeKey(text) {
  let count = 0;
  return text.replace(/\{\{|\}\}|\{[^{}]*\}/g, part => part === "{{" ? "{" : part === "}}" ? "}" : `{${count++}}`);
}

/** Chinese the desktop side can return, with the places that use it. */
export function nativeMessages() {
  const found = new Map();
  const add = (text, place) => { if (!NATIVE_DATA.has(text)) found.set(text, [...found.get(text) ?? [], place]); };
  for (const file of files("src-tauri/src", /\.rs$/)) {
    if (NATIVE_SKIPPED.test(name(file))) continue;
    for (const { text, line } of rustStrings(readFileSync(file, "utf8"))) {
      const place = `${name(file)}:${line}`;
      // A database statement holds messages only where it records a problem.
      if (/^\s*(?:SELECT|INSERT|UPDATE|DELETE|CREATE)\b/.test(text)) for (const [, message] of text.matchAll(/\berror\s*=\s*'([^']*)'/g)) add(message, place);
      else add(nativeKey(text), place);
    }
  }
  return found;
}
