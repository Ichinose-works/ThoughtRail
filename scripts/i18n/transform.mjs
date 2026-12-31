import { dirname, relative, resolve } from "node:path";
import ts from "typescript";

/** Wraps Chinese interface text in src/ in catalog lookups. See src/i18n/runtime.ts for the message format. */

/** Chinese characters, or full-width punctuation that only Chinese text uses. */
export const CHINESE = /[\p{Script=Han}\u3001-\u3011\uff01-\uff5e]/u;
const RUNTIME = resolve(import.meta.dirname, "../../src/i18n/runtime.ts");
const SKIPPED = /\/src\/(?:i18n|dev|data)\/|\.test\.tsx?$|\.d\.ts$|\/vitest\.setup\.ts$/;

export const translates = file => {
  const path = file.replaceAll("\\", "/").split("?")[0];
  return /\/src\/.*\.tsx?$/.test(path) && !SKIPPED.test(path);
};

/** Whitespace rules of JSX text: line breaks and the indentation around them disappear. */
function jsxText(raw) {
  const lines = raw.split(/\r\n|\n|\r/);
  return lines.map((line, index) => {
    let text = line.replaceAll("\t", " ");
    if (index > 0) text = text.trimStart();
    if (index < lines.length - 1) text = text.trimEnd();
    return text;
  }).filter(Boolean).join(" ");
}

function isData(node) {
  const parent = node.parent;
  if (ts.isCallExpression(parent)) return ts.isIdentifier(parent.expression) && parent.expression.text === "untranslated";
  return ts.isLiteralTypeNode(parent) || ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent) ||
    ts.isTaggedTemplateExpression(parent) || ts.isExternalModuleReference(parent) ||
    (ts.isPropertyAssignment(parent) || ts.isPropertySignature(parent) || ts.isPropertyDeclaration(parent)) && parent.name === node;
}

export function transform(code, file) {
  if (!CHINESE.test(code)) return null;
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true,
    file.split("?")[0].endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const messages = [];
  const note = (text, node) => {
    messages.push({ text, line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1 });
    return JSON.stringify(text);
  };
  // Keep every later line where it was, so stack traces and source maps stay right.
  const padded = (text, node) => {
    const count = value => value.split("\n").length - 1;
    return text + "\n".repeat(Math.max(0, count(node.getText()) - count(text)));
  };

  /** Source of a node with everything inside it translated. */
  function print(node) {
    const own = replace(node);
    if (own !== null) return own;
    let text = "", end = node.getStart();
    node.forEachChild(child => {
      const start = child.getStart();
      if (start < end) return;
      text += code.slice(end, start) + print(child);
      end = child.getEnd();
    });
    return text + code.slice(end, node.getEnd());
  }

  function replace(node) {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      if (!CHINESE.test(node.text) || isData(node)) return null;
      const call = `__t(${note(node.text, node)})`;
      return padded(ts.isJsxAttribute(node.parent) ? `{${call}}` : call, node);
    }
    if (ts.isTemplateExpression(node)) {
      const text = node.head.text + node.templateSpans.map((span, index) => `{${index}}${span.literal.text}`).join("");
      if (!CHINESE.test(text) || isData(node)) return null;
      return padded(`__t(${note(text, node)}, ${node.templateSpans.map(span => print(span.expression)).join(", ")})`, node);
    }
    if (ts.isJsxElement(node) || ts.isJsxFragment(node)) {
      if (!node.children.some(child => ts.isJsxText(child) && CHINESE.test(child.text))) return null;
      const values = [];
      let text = "";
      for (const child of node.children) {
        if (ts.isJsxText(child)) text += jsxText(child.text);
        else if (!ts.isJsxExpression(child)) { text += `{${values.length}}`; values.push(print(child)); }
        else if (child.expression) { text += `{${values.length}}`; values.push(print(child.expression)); }
      }
      const key = note(text, node);
      const [open, close] = ts.isJsxElement(node) ? [node.openingElement, node.closingElement] : [node.openingFragment, node.closingFragment];
      return padded(`${print(open)}{${values.length ? `__tx(${key}, ${values.join(", ")})` : `__t(${key})`}}`,
        { getText: () => code.slice(node.getStart(), close.getStart()) }) + close.getText();
    }
    return null;
  }

  const output = print(source);
  if (!messages.length) return null;
  const path = relative(dirname(file.split("?")[0]), RUNTIME).replaceAll("\\", "/").replace(/\.ts$/, "");
  return { messages, code: `import { t as __t, tx as __tx } from ${JSON.stringify(path.startsWith(".") ? path : `./${path}`)};` +
    code.slice(0, source.getStart()) + output + code.slice(source.getEnd()) };
}

/** Vite runs this before the React plugin, on the original TypeScript. */
export const translateInterface = () => ({
  name: "thoughtrail-i18n",
  enforce: "pre",
  transform(code, id) {
    const result = translates(id) ? transform(code, id) : null;
    return result && { code: result.code, map: null };
  }
});
