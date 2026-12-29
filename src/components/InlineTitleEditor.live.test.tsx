// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { InlineTitleEditor } from "./InlineTitleEditor";

afterEach(() => { document.body.replaceChildren(); vi.unstubAllGlobals(); });

it("starts writing over what was dragged across, and over the whole of a name nobody gave", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div")), root = createRoot(host);
  function Title({ title }: { title: string }) {
    const [editing, setEditing] = useState(false);
    return <InlineTitleEditor currentTitle={title} editing={editing} saving={false} onStart={() => setEditing(true)} onSave={() => setEditing(false)} onCancel={() => setEditing(false)} />;
  }
  const drag = async (from: number, to: number) => {
    const text = host.querySelector("h1")!.firstChild!;
    getSelection()!.setBaseAndExtent(text, from, text, to);
    await act(async () => {
      host.querySelector("h1")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, clientX: from * 30 }));
      host.querySelector("h1")!.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: to * 30 }));
      await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
    });
    const input = host.querySelector("input")!;
    return [document.activeElement === input, input.value.slice(input.selectionStart!, input.selectionEnd!)];
  };
  await act(async () => root.render(<Title key="a" title="渡口晚班" />));
  expect(await drag(3, 1)).toEqual([true, "口晚"]);
  await act(async () => root.render(<Title key="b" title="无标题 12" />));
  expect(await drag(1, 3)).toEqual([true, "无标题 12"]);
  await act(async () => root.unmount());
});
