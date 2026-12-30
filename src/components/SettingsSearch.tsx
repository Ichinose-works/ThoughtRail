import { useEffect, useRef, useState, type ReactNode } from "react";
import type { AppSettingsSection } from "./AppSettingsDialog";
import { marked } from "./CommandPalette";
import { Icon } from "./Icon";
import { plain } from "../utils/nameMatch";
import { searchSettings, type SettingsEntry } from "../utils/settingsSearch";
import type { ShortcutPreferences } from "../utils/shortcutPreferences";

/** A search field over the list of sections, which gives way to what was found. */
export function SettingsSearch({ sections, shortcuts, onChoose, children }: {
  sections: readonly { id: AppSettingsSection; label: string }[];
  shortcuts: ShortcutPreferences;
  onChoose: (entry: SettingsEntry) => void;
  children: ReactNode;
}) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const terms = plain(query).split(/\s+/u).filter(Boolean);
  const found = terms.length ? searchSettings(terms, sections, shortcuts) : [];
  const index = Math.min(selected, found.length - 1);
  useEffect(() => { list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest" }); }, [query, index]);

  return <>
    <label className="settings-search"><Icon name="search" size={15} />
      <input type="search" value={query} placeholder="搜索设置" aria-label="搜索设置" autoComplete="off" spellCheck={false}
        role="combobox" aria-expanded={found.length > 0} aria-controls="settings-found" aria-activedescendant={found.length ? `settings-found-${index}` : undefined}
        onChange={event => { setQuery(event.target.value); setSelected(0); }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return;
          const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
          if (step && found.length) { event.preventDefault(); setSelected((index + step + found.length) % found.length); }
          if (event.key === "Enter" && found.length) { event.preventDefault(); onChoose(found[index]); }
          // The first Escape takes back the search, the next one closes the settings.
          if (event.key === "Escape" && query) { event.preventDefault(); setQuery(""); setSelected(0); }
        }} /></label>
    {!terms.length ? children : found.length ? <div ref={list} id="settings-found" className="settings-found" role="listbox" aria-label="找到的设置">
      {found.map((entry, position) => <div key={`${entry.section}:${entry.group}:${entry.label}`} id={`settings-found-${position}`} role="option"
        aria-selected={position === index} onMouseMove={() => { if (position !== index) setSelected(position); }} onClick={() => onChoose(entry)}>
        <span>{marked(entry.label, terms)}</span>
        <small>{[sections.find(section => section.id === entry.section)?.label, entry.group].filter(part => part && part !== entry.label).join(" › ")}</small>
      </div>)}
    </div> : <p className="settings-found-none" role="status">没有匹配的设置</p>}
  </>;
}

const ownText = (element: Element) => [...element.childNodes].map(node => node.nodeType === Node.TEXT_NODE ? node.nodeValue : "").join("").trim();

/** Brings one row of the shown page into view and marks it until the focus moves on. */
export function revealSetting(page: HTMLElement, { label, find = [label] }: SettingsEntry) {
  const texts = [...page.querySelectorAll<HTMLElement>("strong, summary, h4, span, button")];
  const name = find.flatMap(text => texts.find(element => ownText(element) === text) ?? [])[0];
  const row = name?.closest<HTMLElement>("footer, details:not(.settings-more), .settings-inline-section, .settings-rows > *, .shortcut-group, .settings-group");
  if (!row) return;
  for (let fold = name.closest("details"); fold; fold = fold.parentElement?.closest("details") ?? null) fold.open = true;
  name.scrollIntoView?.({ block: "center" });
  // The row, not its control: a held Enter must not go on to change the setting.
  row.tabIndex = -1;
  row.dataset.found = "";
  row.addEventListener("blur", () => { row.removeAttribute("tabindex"); delete row.dataset.found; }, { once: true });
  row.focus({ preventScroll: true });
}
