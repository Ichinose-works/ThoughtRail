import { Fragment, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import type { ThoughtDocument, ThoughtFolder } from "../types";
import { useDocumentTitleDisplay } from "../hooks/useDocumentTitleDisplay";
import { useEscapeKey } from "../hooks/useEscapeKey";
import { findDocumentSearchMatch, type DocumentSearchMatch } from "../utils/library";
import { Icon, type IconName } from "./Icon";
import { HighlightedSnippet } from "./SearchOccurrences";

export interface PaletteCommand {
  label: string;
  /** Other words people look for, such as the name this had elsewhere. */
  words?: string;
  icon?: IconName;
  shortcut?: string;
  disabled?: boolean;
  run: () => void;
}

interface Entry {
  key: string;
  icon: IconName;
  label: string;
  detail?: string;
  snippet?: DocumentSearchMatch;
  shortcut?: string;
  /** Rows that share a heading stand together. */
  group?: string;
  run: () => void;
}

const LIMIT = 12, BODY_LIMIT = 6;
const plain = (text: string) => text.normalize("NFKC").toLocaleLowerCase();

/** Lower is closer: the start of a name, then anywhere in it; words may be typed in any order. */
function closeness(name: string, terms: readonly string[]): number | null {
  const text = plain(name);
  if (!terms.every(term => text.includes(term))) return null;
  return text.startsWith(terms[0]) ? 0 : 1;
}

function marked(text: string, terms: readonly string[]) {
  const lower = text.toLocaleLowerCase();
  const term = terms.find(item => lower.includes(item));
  if (!term || lower.length !== text.length) return text;
  const at = lower.indexOf(term);
  return <>{text.slice(0, at)}<mark>{text.slice(at, at + term.length)}</mark>{text.slice(at + term.length)}</>;
}

/** The one place to look for something: a draft by name or by its words, a folder, or a command. */
export function CommandPalette({ documents, folders, recentIds, openId, commands, showDraftTitles, onOpenDocument, onOpenFolder, onSearchLibrary, commandsFirst = false, onClose }: {
  documents: readonly ThoughtDocument[];
  folders: ThoughtFolder[];
  /** Most recently visited first. */
  recentIds: readonly string[];
  /** Already in front of the writer, so not offered as somewhere to go. */
  openId?: string | null;
  commands: readonly PaletteCommand[];
  showDraftTitles?: boolean;
  onOpenDocument: (id: string, match?: DocumentSearchMatch) => void;
  onOpenFolder: (id: string) => void;
  onSearchLibrary: (query: string) => void;
  /** Opened to look through the commands, not to go somewhere. */
  commandsFirst?: boolean;
  onClose: () => void;
}) {
  const displayTitle = useDocumentTitleDisplay();
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const root = useRef<HTMLElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const settled = useDeferredValue(query);
  // Read while rendering: the field takes the focus before any effect runs.
  const [origin] = useState(() => document.activeElement);
  useEffect(() => () => { if (origin instanceof HTMLElement && origin.isConnected) origin.focus({ preventScroll: true }); }, [origin]);
  useEscapeKey(root, onClose);

  const entries = useMemo<Entry[]>(() => {
    const names = new Map(folders.map(folder => [folder.id, folder.name]));
    const documentEntry = (doc: ThoughtDocument, match?: DocumentSearchMatch): Entry => ({ key: `doc:${doc.id}`, icon: "page",
      label: displayTitle(doc), detail: names.get(doc.folderId), snippet: match, run: () => onOpenDocument(doc.id, match) });
    const commandEntry = (item: PaletteCommand): Entry => ({ key: `command:${item.label}`, icon: item.icon ?? "command",
      label: item.label, shortcut: item.shortcut, run: item.run });
    const available = commands.filter(item => !item.disabled);
    const terms = plain(settled).split(/\s+/u).filter(Boolean);
    if (!terms.length) {
      const known = new Map(documents.map(doc => [doc.id, doc]));
      const recent = [...new Set([...recentIds, ...[...documents].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0)).map(doc => doc.id)])]
        .filter(id => id !== openId).flatMap(id => known.get(id) ?? []).slice(0, 5);
      // Every command is here to be scrolled to, for whoever does not know its name.
      return [...(commandsFirst ? [] : recent).map(doc => ({ ...documentEntry(doc), group: "刚看过" })),
        ...available.map(item => ({ ...commandEntry(item), group: "命令" }))];
    }
    const ranked: { score: number; entry: Entry }[] = [];
    const titled = new Set<string>();
    for (const doc of documents) {
      const near = closeness(displayTitle(doc), terms) ?? closeness(doc.title, terms);
      if (near === null) continue;
      titled.add(doc.id); ranked.push({ score: near * 2, entry: documentEntry(doc) });
    }
    for (const item of available) {
      const near = closeness(item.label, terms);
      if (near !== null) ranked.push({ score: near * 2 + .5, entry: commandEntry(item) });
      else if (item.words && closeness(item.words, terms) !== null) ranked.push({ score: 3, entry: commandEntry(item) });
    }
    for (const folder of folders) {
      if (closeness(folder.name, terms) !== null) ranked.push({ score: 3.5, entry: { key: `folder:${folder.id}`, icon: "stack",
        label: folder.name, detail: "一图流", run: () => onOpenFolder(folder.id) } });
    }
    let bodies = 0;
    for (const doc of documents) {
      if (bodies === BODY_LIMIT) break;
      if (titled.has(doc.id)) continue;
      const match = findDocumentSearchMatch(doc, settled, folders, "body", showDraftTitles);
      if (match) { bodies++; ranked.push({ score: 4, entry: { ...documentEntry(doc, match), group: "正文" } }); }
    }
    // Names first; the few passages keep their place below however many names match.
    const named = ranked.filter(item => !item.entry.group).sort((a, b) => a.score - b.score).slice(0, LIMIT - bodies);
    return [...named, ...ranked.filter(item => item.entry.group)].map(item => item.entry)
      .concat({ key: "search", icon: "search", label: "在左栏列出全部结果", group: "", run: () => onSearchLibrary(settled.trim()) });
  }, [settled, documents, folders, recentIds, openId, commands, commandsFirst, displayTitle, showDraftTitles]);
  const terms = plain(settled).split(/\s+/u).filter(Boolean);
  const index = Math.min(selected, entries.length - 1);
  // Run once the palette is gone: many commands do nothing while a dialog is open.
  const choose = (entry: Entry | undefined) => { if (entry) { onClose(); window.setTimeout(entry.run); } };
  useEffect(() => { list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest" }); }, [index]);

  return <div className="palette-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
    <section ref={root} className="palette" role="dialog" aria-modal="true" aria-label="搜索">
      <label className="palette__field"><Icon name="search" size={18} />
        <input autoFocus value={query} placeholder="搜索文档、文件夹和命令" aria-label="搜索" autoComplete="off" spellCheck={false}
          role="combobox" aria-expanded="true" aria-controls="palette-list" aria-activedescendant={entries[index] && `palette-${index}`}
          onChange={event => { setQuery(event.target.value); setSelected(0); }}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing) return;
            const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
            if (step) { event.preventDefault(); setSelected((index + step + entries.length) % entries.length); }
            // Results follow the query a moment later; only act on the ones for what was typed.
            if (event.key === "Enter") { event.preventDefault(); if (settled === query) choose(entries[index]); }
          }} /></label>
      <div ref={list} id="palette-list" className="palette__list" role="listbox" aria-label="结果">
        {entries.map((entry, position) => <Fragment key={entry.key}>
          {entry.group !== undefined && entry.group !== entries[position - 1]?.group && <div role="presentation" className="palette__group">{entry.group}</div>}
          <div id={`palette-${position}`} role="option" aria-selected={position === index}
          className={`palette__item${entry.key === "search" ? " palette__item--all" : ""}`} onMouseMove={() => { if (position !== index) setSelected(position); }} onClick={() => choose(entry)}>
          <Icon name={entry.icon} />
          <span className="palette__name">{marked(entry.label, terms)}
            {entry.snippet && <small><HighlightedSnippet match={entry.snippet} /></small>}</span>
          {entry.detail && <span className="palette__detail">{entry.detail}</span>}
          {entry.shortcut && <kbd>{entry.shortcut}</kbd>}
        </div></Fragment>)}
      </div>
    </section>
  </div>;
}
