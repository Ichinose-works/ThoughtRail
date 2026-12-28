import { useReducer, useRef } from "react";
import type { SideDrafts } from "../services/sideDrafts";

interface SideTabs {
  active: string | null;
  last: string | null;
  order: string[];
}

const emptyTabs: SideTabs = { active: null, last: null, order: [] };

function sharedLast(key: string): string | null {
  try { return localStorage.getItem(key + ".last-used"); } catch { return null; }
}

export function useSideDraftTabs() {
  const byOwner = useRef(new Map<string, SideTabs>());
  const [, redraw] = useReducer((value: number) => value + 1, 0);
  const get = (key: string) => byOwner.current.get(key) ?? emptyTabs;

  function put(key: string, tabs: SideTabs) {
    byOwner.current.set(key, tabs);
    redraw();
  }
  function remember(key: string, id: string) {
    const entry = byOwner.current.get(key);
    if (entry && entry.last !== id) put(key,{...entry,last:id});
    try { localStorage.setItem(key + ".last-used", id); } catch { /* This window still retains its choice. */ }
  }
  function reconcile(key: string, library: SideDrafts, removedId?: string) {
    const old = byOwner.current.get(key);
    const order = library.drafts.map(draft => draft.id);
    const ids = new Set(order);
    const previousIndex = old?.active ? old.order.indexOf(old.active) : -1;
    const adjacent = previousIndex >= 0 ? order[Math.min(previousIndex, order.length - 1)] : undefined;
    const fallback = [sharedLast(key), library.lastUsedId, library.drafts[0]?.id]
      .find((id): id is string => !!id && ids.has(id)) ?? null;
    // A remote removal must not silently redirect a pending cut to another draft.
    const last = old?.last && old.last !== removedId ? old.last : adjacent ?? fallback;
    if (removedId && sharedLast(key) === removedId) {
      try {
        if (last && ids.has(last)) localStorage.setItem(key + ".last-used", last);
        else localStorage.removeItem(key + ".last-used");
      } catch { /* Local state still applies. */ }
    }
    const active = old?.active && ids.has(old.active) ? old.active : adjacent ?? fallback;
    put(key, { active, last, order });
  }
  function open(key: string, id: string) {
    put(key, { ...get(key), active: id, last: id });
    remember(key, id);
  }
  function forget(key: string) {
    byOwner.current.delete(key);
    try { localStorage.removeItem(key + ".last-used"); } catch { /* Storage may be unavailable. */ }
    redraw();
  }
  return { get, open, remember, reconcile, forget,
    last: (key: string) => byOwner.current.has(key) ? get(key).last : sharedLast(key) };
}
