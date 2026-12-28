import { useState } from "react";
import type { AiJobKind, AiModelSelection, AiTaskModelChoices } from "../types";

const EMPTY: AiTaskModelChoices = {};

/** One-shot choices belong to the displayed document/batch in this window. */
export function useTaskModelChoices(scope: string | null) {
  const [state, setState] = useState({ scope, choices: EMPTY });
  if (state.scope !== scope) setState({ scope, choices: EMPTY });
  const choices = state.scope === scope ? state.choices : EMPTY;

  function select(kind: AiJobKind, selection: AiModelSelection | null) {
    setState((current) => {
      if (!scope || current.scope !== scope) return current;
      if (!selection && !current.choices[kind]) return current;
      const next = { ...current.choices };
      if (selection) next[kind] = selection;
      else delete next[kind];
      return { scope, choices: next };
    });
  }

  function consume(kinds: AiJobKind[]) {
    setState((current) => {
      if (current.scope !== scope) return current;
      // An earlier asynchronous enqueue must not clear a subsequently changed choice.
      const submitted = kinds.filter((kind) => choices[kind] && current.choices[kind] === choices[kind]);
      if (!submitted.length) return current;
      const next = { ...current.choices };
      for (const kind of submitted) delete next[kind];
      return { scope, choices: next };
    });
  }

  return { scope, choices, select, consume };
}
