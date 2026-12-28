import { expect, it } from "vitest";
import { startupPresentation } from "./startupPresentation";
import { DEFAULT_EDITOR_DISPLAY_PREFERENCES } from "./editorDisplayPreferences";
const inherited = { sidebarHidden: false, viewMode: "flow" as const, display: { ...DEFAULT_EDITOR_DISPLAY_PREFERENCES, quickIdeaMode: true, fontScale: 1.25 } };
it("applies only explicit presentation overrides before mounting, keeping inherited preferences immutable", () => {
  expect(startupPresentation({}, inherited, false)).toEqual(inherited);
  expect(startupPresentation({ sidebar: "hide" }, inherited, false)).toEqual({ ...inherited, sidebarHidden: true });
  expect(startupPresentation({ mode: "single" }, inherited, false)).toMatchObject({ viewMode: "single", display: { quickIdeaMode: false, fontScale: 1.25 } });
  expect(inherited.display.quickIdeaMode).toBe(true);
});
it("converts flow only when creating, and continues to honor the explicit sidebar", () => {
  expect(startupPresentation({ mode: "flow", sidebar: "hide" }, inherited, true)).toMatchObject({ viewMode: "single", sidebarHidden: true, display: { quickIdeaMode: true } });
  expect(startupPresentation({ mode: "flow", sidebar: "show" }, inherited, false)).toMatchObject({ viewMode: "flow", sidebarHidden: false, display: { quickIdeaMode: false } });
  expect(startupPresentation({ mode: "quick" }, inherited, false).viewMode).toBe("single");
});
