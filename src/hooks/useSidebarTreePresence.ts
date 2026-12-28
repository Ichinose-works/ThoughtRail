import { useLayoutEffect, useState } from "react";
import { SIDEBAR_LIST_DURATION, useReducedSidebarMotion } from "../components/SidebarCollapse";

/** Merge departing virtual rows at their old position without changing target order. */
function retainDeparting<T extends { key: string }>(previous: T[], target: T[]): T[] {
  const targetKeys = new Set(target.map(row => row.key));
  const before = new Map<string, T[]>();
  let departing: T[] = [];
  for (const row of previous) {
    if (!targetKeys.has(row.key)) departing.push(row);
    else if (departing.length) { before.set(row.key, departing); departing = []; }
  }
  return [...target.flatMap(row => [...(before.get(row.key) ?? []), row]), ...departing];
}

export function useSidebarTreePresence<T extends { key: string }>(target: T[], expansionKey: string, ready: boolean) {
  const reduced = useReducedSidebarMotion();
  const enabled = ready && !reduced;
  const [state, setState] = useState({ target, expansionKey, enabled, rows: target,
    factors: new Map<string, number>(), starts: new Map<string, number>() });
  // Reconcile during render, so the virtualizer never paints a removed row before retention.
  if (state.target !== target || state.expansionKey !== expansionKey || state.enabled !== enabled) {
    const sameStructure = state.enabled === enabled && state.expansionKey === expansionKey &&
      state.target.length === target.length && state.target.every((row, index) => row.key === target[index].key);
    if (sameStructure) {
      // Save/navigation receipts rebuild row objects while an expansion runs.
      // Refresh their contents without cancelling or restarting the animation.
      const fresh = new Map(target.map(row => [row.key, row]));
      setState({ ...state, target, rows: state.rows.map(row => fresh.get(row.key) ?? row) });
    } else {
    const animate = enabled && state.enabled && state.expansionKey !== expansionKey;
    const oldKeys = new Set(state.rows.map(row => row.key));
    const newKeys = new Set(target.map(row => row.key));
    const rows = animate ? retainDeparting(state.rows, target) : target;
    const starts = new Map<string, number>();
    if (animate) for (const row of rows) {
      const from = state.factors.get(row.key) ?? (oldKeys.has(row.key) ? 1 : 0);
      if (from !== (newKeys.has(row.key) ? 1 : 0)) starts.set(row.key, from);
    }
    setState({ target, expansionKey, enabled,
      rows, starts, factors: starts
    });
    }
  }
  useLayoutEffect(() => {
    if (!state.starts.size) return;
    const keys = new Set(state.target.map(row => row.key));
    let frame: number, timer: number;
    let startedAt: number | undefined;
    const finish = () => setState(current => current.starts !== state.starts ? current : {
      ...current, rows: current.target, factors: new Map(), starts: new Map()
    });
    const tick = (now: number) => {
      if (startedAt === undefined) {
        startedAt = now;
        // A throttled animation frame must not leave collapsed rows mounted.
        timer = window.setTimeout(finish, SIDEBAR_LIST_DURATION + 32);
      }
      const progress = Math.min(1, (now - startedAt) / SIDEBAR_LIST_DURATION);
      const eased = 1 - Math.pow(1 - progress, 3);
      const factors = new Map([...state.starts].map(([key, from]) => [key, from + ((keys.has(key) ? 1 : 0) - from) * eased]));
      setState(current => current.starts !== state.starts ? current : progress === 1
        ? { ...current, rows: current.target, factors: new Map(), starts: new Map() }
        : { ...current, factors });
      if (progress < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => { cancelAnimationFrame(frame); window.clearTimeout(timer); };
  }, [state.starts]);
  const targetKeys = new Set(target.map(row => row.key));
  return { rows: state.rows, factors: state.factors, targetKeys };
}
