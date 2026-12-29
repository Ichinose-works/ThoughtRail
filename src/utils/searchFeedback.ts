import type { EditorState } from "@codemirror/state";
import { getSearchQuery } from "@codemirror/search";
import { selectionSearchState } from "../selectionSearch";

export function editorSearchFeedback(state: EditorState): string {
  const query = getSearchQuery(state), scope = state.field(selectionSearchState, false);
  if (scope?.enabled && !scope.range) return "选区已失效，重新选一段即可";
  if (!query.search) return "";
  if (!query.valid) return "表达式无效";
  const cursor = query.getCursor(state, scope?.enabled ? scope.range!.from : 0,
    scope?.enabled ? scope.range!.to : state.doc.length);
  let total = 0, current = 0;
  for (let item = cursor.next(); !item.done; item = cursor.next()) {
    ++total;
    if (item.value.from === state.selection.main.from && item.value.to === state.selection.main.to) current = total;
  }
  return total ? current ? `${current} / ${total}` : `${total} 处` : "没有匹配";
}
