import type { Range, Text } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { legacyHiddenMarkup, thoughtRailHeadingLevel, thoughtRailInlineStyleRanges, type InlineStyleRange } from "./editorExtensions";
import { editorCommentRanges } from "./utils/editorComments";

interface Span { from: number; to: number }
interface HiddenGroup extends Span { markers: Span[] }

const conceal = Decoration.replace({});
// "U: " marks a paragraph that starts with prose. Before a format delimiter,
// U alone suffices. Keep identifiers (U_disk), drive paths and "U 盘" literal.
const paragraphPrefix = /^U(?:: | (?=[*_~]|\/[*_~])|(?=[*~]|\/[*_~]))/;

// Use the same matched format spans that paint the text, including nested ***
// and the explicit /…/ block forms. Only their delimiters are replaced.
function delimiterSize(text: string, range: InlineStyleRange) {
  const block = text[range.from] === "/";
  const start = range.from + Number(block);
  let size = 1;
  if (range.className === "tr-strong" ||
      (range.className === "tr-underline" && text.startsWith("__", start)) ||
      (range.className === "tr-strike" && text.startsWith("~~", start))) size = 2;
  return size + Number(block);
}

function hiddenGroups(doc: Text): HiddenGroup[] {
  const text = doc.toString();
  if (!/^U/m.test(text) && !text.includes("~{")) return [];
  const comments = editorCommentRanges(text);
  const protectedSpans = [...comments];
  const literals = /(?<![\\\x60])(\x60+)(?!\x60)[\s\S]*?(?<!\x60)\1(?!\x60)|\]\((?:\\.|[^)\n])*\)|(?:https?:\/\/|[A-Za-z]:[\\/])[^\s<>]+|^ {0,3}\[[^\]\n]+\]:[^\n]*|<[^>\n]+>/gm;
  for (const match of text.matchAll(literals)) {
    protectedSpans.push({ from: match.index!, to: match.index! + match[0].length });
  }
  const protectedAt = (pos: number) => protectedSpans.some(span => span.from <= pos && pos < span.to);
  const paragraphs: HiddenGroup[] = [];
  let paragraph: HiddenGroup | undefined;
  for (let n = 1; n <= doc.lines; n++) {
    const line = doc.line(n);
    const prefix = paragraphPrefix.exec(line.text);
    if (prefix && !protectedAt(line.from)) {
      paragraph = { from: line.from, to: line.to, markers: [{ from: line.from, to: line.from + prefix[0].length }] };
      paragraphs.push(paragraph);
    } else if (!line.text.trim() || (paragraph && thoughtRailHeadingLevel(line.text, line.from, comments) !== null)) {
      paragraph = undefined;
    } else if (paragraph) {
      paragraph.to = line.to;
    }
  }
  if (paragraphs.length) {
    let i = 0;
    for (const range of thoughtRailInlineStyleRanges(text)) {
      while (i < paragraphs.length && paragraphs[i].to <= range.from) i++;
      const group = paragraphs[i];
      if (!group) break;
      if (range.from < group.from || range.to > group.to ||
          protectedAt(range.from) || protectedAt(range.to - 1)) continue;
      const size = delimiterSize(text, range);
      group.markers.push({ from: range.from, to: range.from + size }, { from: range.to - size, to: range.to });
    }
  }

  // Saved local wrappers keep their original reveal-on-edit behavior.
  const groups: HiddenGroup[] = [];
  for (const match of text.matchAll(legacyHiddenMarkup)) {
    const from = match.index!, to = from + match[0].length;
    if (protectedSpans.some(span => from < span.to && span.from < to) ||
        (/\\+$/.exec(text.slice(0, from))?.[0].length ?? 0) % 2) continue;
    const size = match[1].length;
    const markers = [{ from, to: from + 2 + size }, { from: to - 1 - size, to }];
    const parent = paragraphs.find(group => group.from <= from && to <= group.to);
    if (parent) parent.markers.push(...markers);
    else groups.push({ from, to, markers });
  }
  // U applies to a paragraph, but editing reveals only the touched source lines.
  // A previous wrapper and a paragraph can cover the same delimiter.
  for (const paragraph of paragraphs) {
    let lineGroup: HiddenGroup | undefined;
    for (const marker of paragraph.markers.sort((a, b) => a.from - b.from)) {
      if (!lineGroup || marker.from > lineGroup.to) {
        const { from, to } = doc.lineAt(marker.from);
        lineGroup = { from, to, markers: [] };
        groups.push(lineGroup);
      }
      const last = lineGroup.markers.at(-1);
      if (last && marker.from <= last.to) last.to = Math.max(last.to, marker.to);
      else lineGroup.markers.push(marker);
    }
  }
  return groups;
}

export const hiddenFormat = ViewPlugin.fromClass(class {
  groups: HiddenGroup[];
  decorations: DecorationSet;

  constructor(view: EditorView) {
    this.groups = hiddenGroups(view.state.doc);
    this.decorations = this.render(view);
  }

  update(update: ViewUpdate) {
    if (update.docChanged) this.groups = hiddenGroups(update.state.doc);
    if (update.docChanged || update.selectionSet || update.focusChanged) this.decorations = this.render(update.view);
  }

  render(view: EditorView) {
    const ranges: Range<Decoration>[] = [];
    for (const group of this.groups) {
      if (view.hasFocus && view.state.selection.ranges.some(r => r.from <= group.to && r.to >= group.from)) continue;
      for (const marker of group.markers) ranges.push(conceal.range(marker.from, marker.to));
    }
    return Decoration.set(ranges, true);
  }
}, { decorations: plugin => plugin.decorations });
