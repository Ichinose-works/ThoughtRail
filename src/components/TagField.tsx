import { useId, useMemo, useRef, useState, type Ref } from "react";
import type { ThoughtDocument } from "../types";
import { Icon } from "./Icon";

export const MAX_TAGS = 30, MAX_TAG_LENGTH = 40;

/** Adds what was typed or pasted; commas and line breaks separate tags. */
export function addTags(current: readonly string[], text: string): string[] {
  const tags = [...current], seen = new Set(current.map(tag => tag.toLocaleLowerCase()));
  for (const item of text.split(/[\r\n,，、]/u)) {
    const tag = item.trim().replace(/^#+/u, "").trim(), key = tag.toLocaleLowerCase();
    if (!tag || seen.has(key)) continue;
    seen.add(key); tags.push(tag);
  }
  return tags;
}

export function tagProblem(tags: readonly string[]): string | null {
  return tags.length > MAX_TAGS ? `最多 ${MAX_TAGS} 个标签`
    : tags.some(tag => Array.from(tag).length > MAX_TAG_LENGTH) ? `每个标签最多 ${MAX_TAG_LENGTH} 个字` : null;
}

/** Tags already used in the library, the common ones first. */
export function useKnownTags(documents: readonly ThoughtDocument[]) {
  return useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of documents) for (const tag of item.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1]).map(([tag]) => tag);
  }, [documents]);
}

/** The tags themselves, each removable, and a place to type the next one. */
export function TagField({ id, tags, text, known, disabled, onTags, onText, onEmptyEnter, inputRef }: {
  id?: string;
  tags: string[];
  text: string;
  known: readonly string[];
  disabled?: boolean;
  onTags: (tags: string[]) => void;
  onText: (text: string) => void;
  /** Enter with nothing typed: the writer is done here. */
  onEmptyEnter: () => void;
  inputRef: Ref<HTMLInputElement> & { current: HTMLInputElement | null };
}) {
  const field = useRef<HTMLDivElement>(null);
  const listId = useId();
  const take = (value: string) => { setChosen(-1); onTags(addTags(tags, value)); onText(""); inputRef.current?.focus({ preventScroll: true }); };
  const needle = text.trim().replace(/^#+/u, "").toLocaleLowerCase();
  const taken = new Set(tags.map(tag => tag.toLocaleLowerCase()));
  const [chosen, setChosen] = useState(-1);
  const suggestions = needle ? known.filter(tag => !taken.has(tag.toLocaleLowerCase()) && tag.toLocaleLowerCase().includes(needle) &&
    tag.toLocaleLowerCase() !== needle).slice(0, 5) : [];
  return <div ref={field} className="info-tags" onMouseDown={event => { if (event.target === event.currentTarget) { event.preventDefault(); inputRef.current?.focus(); } }}>
    {tags.map(tag => <span className="info-tag" key={tag}>#{tag}<button type="button" aria-label={`移除标签 ${tag}`} disabled={disabled}
      onMouseDown={event => event.preventDefault()} onClick={() => onTags(tags.filter(item => item !== tag))}><Icon name="close" size={11} /></button></span>)}
    <span className="info-tags__next">
      <input ref={inputRef} id={id} aria-label={id ? undefined : "添加标签"} value={text} disabled={disabled} placeholder="添加标签" aria-invalid={!!tagProblem(addTags(tags, text))}
        role="combobox" aria-expanded={suggestions.length > 0} aria-autocomplete="list" autoComplete="off"
        aria-controls={suggestions.length ? `${listId}-list` : undefined} aria-activedescendant={suggestions[chosen] ? `${listId}-${chosen}` : undefined}
        onChange={event => { setChosen(-1); const value = event.target.value; if (/[,，、\n]/u.test(value) && !(event.nativeEvent as InputEvent).isComposing) take(value); else onText(value); }}
        // A one-line field drops line breaks before `onChange`, which would run the pasted tags together.
        onPaste={event => {
          const pasted = event.clipboardData.getData("text"), { selectionStart, selectionEnd } = event.currentTarget;
          if (!/[\r\n]/u.test(pasted)) return;
          event.preventDefault();
          take(text.slice(0, selectionStart ?? text.length) + pasted + text.slice(selectionEnd ?? text.length));
        }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return;
          const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
          if (step && suggestions.length) { event.preventDefault(); setChosen((chosen + step + suggestions.length + 1) % (suggestions.length + 1)); return; }
          if (event.key === "Tab" && suggestions.length && !event.shiftKey) { event.preventDefault(); take(suggestions[Math.max(0, chosen)]); return; }
          // What is half typed is dropped first; only then does Escape leave the field.
          if (event.key === "Escape" && text) { event.preventDefault(); event.stopPropagation(); event.nativeEvent.stopImmediatePropagation(); onText(""); return; }
          if (event.key === "Enter") { event.preventDefault(); if (suggestions[chosen]) take(suggestions[chosen]); else if (text.trim()) take(text); else onEmptyEnter(); }
          if (event.key === "Backspace" && !text && tags.length) { event.preventDefault(); onTags(tags.slice(0, -1)); }
        }} />
      {suggestions.length > 0 && <span className="info-suggestions" role="listbox" id={`${listId}-list`} aria-label="已有标签">{suggestions.map((tag, index) =>
        <button type="button" role="option" tabIndex={-1} id={`${listId}-${index}`} aria-selected={index === chosen} key={tag} onMouseDown={event => event.preventDefault()} onClick={() => take(tag)}>#{tag}</button>)}</span>}
    </span>
  </div>;
}
