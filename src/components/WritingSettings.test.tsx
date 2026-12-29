// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { DEFAULT_EDITOR_DISPLAY_PREFERENCES } from "../utils/editorDisplayPreferences";
import { WritingSettings } from "./WritingSettings";

it("chooses the toolbar's tools and returns them to the default", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div"), root = createRoot(host), change = vi.fn();
  const button = (name: string) => [...host.querySelectorAll("button")].find(item => item.textContent === name)!;
  await act(async () => root.render(<WritingSettings more preferences={DEFAULT_EDITOR_DISPLAY_PREFERENCES} onChange={change} />));
  expect(button("历史").getAttribute("aria-pressed")).toBe("false");
  expect(button("恢复默认").disabled).toBe(true);
  await act(async () => button("历史").click());
  const next = change.mock.lastCall![0];
  expect(next.quickToolbarHidden).not.toContain("history");
  await act(async () => root.render(<WritingSettings more preferences={next} onChange={change} />));
  await act(async () => button("恢复默认").click());
  expect(change.mock.lastCall![0].quickToolbarHidden).toEqual(DEFAULT_EDITOR_DISPLAY_PREFERENCES.quickToolbarHidden);
  await act(async () => root.unmount()); vi.unstubAllGlobals();
});
