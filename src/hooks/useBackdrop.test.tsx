// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { BACKDROP_KEY, DEFAULT_BACKDROP_CHOICES, type BackdropPreferences } from "../utils/backdrop";
import { DEFAULT_THEME_PREFERENCES } from "../utils/themePreferences";
import { useBackdrop, type Backdrop } from "./useBackdrop";

const read = vi.hoisted(() => vi.fn());
vi.mock("../services/backdrop", () => ({ backdropUrl: read }));

it("shows a missing picture again once the same one has been chosen", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("URL", { revokeObjectURL: vi.fn() });
  const saved: BackdropPreferences = { ...DEFAULT_BACKDROP_CHOICES, image: "a".repeat(64), ratio: 1.5, tones: ["#101010", "#f0f0f0"], palettes: [DEFAULT_THEME_PREFERENCES] };
  localStorage.setItem(BACKDROP_KEY, JSON.stringify(saved));
  read.mockRejectedValueOnce("missing").mockResolvedValue("blob:x");
  let current!: Backdrop;
  const Probe = () => { current = useBackdrop(); return null; };
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Probe />));
  expect(current).toMatchObject({ url: null, error: "missing" });
  await act(async () => current.change({ ...saved, x: 0 }));
  expect(current).toMatchObject({ url: "blob:x", error: null });
  await act(async () => current.change({ ...saved, x: 10 }));
  expect(read).toHaveBeenCalledTimes(2);
  await act(async () => root.unmount()); localStorage.clear(); vi.unstubAllGlobals();
});
