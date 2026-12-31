// @vitest-environment jsdom
import { act, useLayoutEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MarkdownEditor } from "./MarkdownEditor";
import { rememberPassages } from "../services/passages";

let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(window, "requestAnimationFrame").mockImplementation(() => 1);
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => undefined);
  Object.defineProperty(Range.prototype, "getClientRects", { configurable: true, value: () => [] });
});
afterEach(async () => {
  await act(async () => root?.unmount()); document.body.replaceChildren();
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

it("keeps the order of what is typed while the page still takes in the letter before", async () => {
  const id = "fast-typing", start = "甲\n\n收起";
  rememberPassages(id, start, [{ id: "p1", sideId: "side", from: 3, to: 5, lead: 0, tail: 0 }], 1);
  const host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  const view = () => EditorView.findFromDOM(host.querySelector<HTMLElement>(".cm-editor")!)!;
  const type = (text: string) => view().dispatch(view().state.replaceSelection(text), { userEvent: "input.type" });
  function Page() {
    const [body, setBody] = useState(start);
    // The next key arrives right after the page has taken in 「乙」, before anything put off until later.
    useLayoutEffect(() => { if (body.startsWith("甲乙\n")) type("丙"); }, [body]);
    return <MarkdownEditor value={body} onChange={setBody} documentId={id} ariaLabel="正文" />;
  }
  await act(async () => root.render(<Page />));
  await act(async () => { view().dispatch({ selection: { anchor: 1 } }); type("乙"); });
  await act(async () => type("丁"));
  expect(view().state.doc.toString()).toBe("甲乙丙丁\n\n收起");
});
