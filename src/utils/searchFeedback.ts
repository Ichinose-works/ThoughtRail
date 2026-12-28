import type { EditorState } from "@codemirror/state";
import { getSearchQuery } from "@codemirror/search";
import { selectionSearchState } from "../selectionSearch";

export function editorSearchFeedback(state: EditorState): string {
  const query = getSearchQuery(state), scope = state.field(selectionSearchState, false);
  if (!query.search) return "请输入查找内容";
  if (!query.valid) return "查询无效，请检查正则表达式";
  if (scope?.enabled && !scope.range) return "选区已失效，请重新选择";
  const cursor = query.getCursor(state, scope?.enabled ? scope.range!.from : 0,
    scope?.enabled ? scope.range!.to : state.doc.length);
  let total = 0, current = 0;
  for (let item = cursor.next(); !item.done; item = cursor.next()) {
    ++total;
    if (item.value.from === state.selection.main.from && item.value.to === state.selection.main.to) current = total;
  }
  return total ? `${current ? `第 ${current} 处 · ` : ""}共 ${total} 处` : "没有匹配";
}
