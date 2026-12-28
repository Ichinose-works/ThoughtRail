import { expect, it } from "vitest";
import { DocumentNavigationHistory } from "./documentNavigation";
const visit = (id: string, position = 0) => ({ documentId: id, view: { documentId: id, anchor: position, head: position, scrollTop: position, updatedAt: 1 } });
it("keeps independent visit positions, discards the forward branch and skips deleted targets", () => {
  const history = new DocumentNavigationHistory();
  history.record(visit("a", 12), visit("b"));
  history.record(visit("b", 30), visit("c"));
  const target = history.target(-1, id => id !== "b")!;
  expect(history.entries[target].view?.scrollTop).toBe(12);
  history.arrive(target, visit("c", 50));
  expect(history.entries[2].view?.scrollTop).toBe(50);
  history.record(visit("a", 20), visit("d"));
  expect(history.entries.map(v => v.documentId)).toEqual(["a", "d"]);
  expect(history.target(1, () => true)).toBe(null);
});
it("does not advance history until navigation succeeds and bounds the session", () => {
  const history = new DocumentNavigationHistory();
  for (let i = 0; i < 150; i++) history.record(visit(String(i)), visit(String(i + 1)));
  expect(history.entries).toHaveLength(100);
  const before = history.index;
  history.target(-1, () => true);
  expect(history.index).toBe(before);
  history.record(visit("150"), visit("150"));
  expect(history.index).toBe(before);
});
