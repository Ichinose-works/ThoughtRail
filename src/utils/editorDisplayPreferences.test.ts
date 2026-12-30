import { describe, expect, it } from "vitest";
import {
  DEFAULT_EDITOR_DISPLAY_PREFERENCES,
  EDITOR_DISPLAY_PREFERENCES_KEY,
  PREVIOUS_EDITOR_DISPLAY_PREFERENCES_KEY,
  editorDisplayCssVariables,
  loadEditorDisplayPreferences,
  parseEditorDisplayPreferences,
  persistEditorDisplayPreferences,
  stepEditorFontScale
} from "./editorDisplayPreferences";

function memoryStorage(initialValue: string | null = null, previousValue: string | null = null) {
  const values = new Map<string, string>();
  if (initialValue !== null) values.set(EDITOR_DISPLAY_PREFERENCES_KEY, initialValue);
  if (previousValue !== null) values.set(PREVIOUS_EDITOR_DISPLAY_PREFERENCES_KEY, previousValue);
  return {
    getItem(key: string) {
      return values.get(key) ?? null;
    },
    setItem(key: string, nextValue: string) {
      expect(key).toBe(EDITOR_DISPLAY_PREFERENCES_KEY);
      values.set(key, nextValue);
    },
    value: () => values.get(EDITOR_DISPLAY_PREFERENCES_KEY) ?? null
  };
}

describe("editor display preferences", () => {
  it("restores the single-document title separately from the body and inherits it in a fresh window", () => {
    const storage = memoryStorage();
    const values = parseEditorDisplayPreferences(JSON.stringify({
      titleFontFamily: "custom", titleCustomFontName: '  稿名 A"B  ', titleFontSize: 24, titleDividerVisible: false,
      fontFamily: "monospace", fontScale: 1.25
    }));
    persistEditorDisplayPreferences(values, storage);
    const restored = loadEditorDisplayPreferences(storage);
    expect(loadEditorDisplayPreferences(memoryStorage(), restored)).toEqual(restored);
    expect(editorDisplayCssVariables(restored)).toMatchObject({
      "--editor-font-size": "20px",
      "--manuscript-title-size": "24px", "--manuscript-title-rule": "0px",
      "--manuscript-title-family": expect.stringContaining('稿名 A\\"B')
    });
    expect(editorDisplayCssVariables({ ...restored, titleFontFamily: "body" })["--manuscript-title-family"]).toBe("var(--editor-font-family)");
    for (const raw of ["{}", '{"titleFontSize":"24","titleFontFamily":"unknown","titleDividerVisible":"false"}']) {
      expect(parseEditorDisplayPreferences(raw)).toMatchObject({
        titleFontFamily: "serif", titleFontSize: "auto", titleDividerVisible: true, titleCustomFontName: ""
      });
    }
  });
  it("restores the image preview height and supplies a compatible viewport limit for existing settings", () => {
    const storage = memoryStorage();
    persistEditorDisplayPreferences({ ...DEFAULT_EDITOR_DISPLAY_PREFERENCES, imagePreviewHeightPercent: 47, imagePreviewHeightMode: "percent" }, storage);
    expect(editorDisplayCssVariables(loadEditorDisplayPreferences(storage))["--editor-image-height-percent"]).toBe("47");
    for (const invalid of [undefined, -1, 101, "60"]) {
      expect(parseEditorDisplayPreferences(JSON.stringify({ imagePreviewHeightPercent: invalid })).imagePreviewHeightPercent).toBe(33);
    }
  });
  it("recognizes old automatically stored 33 and keeps old custom limits and explicitly selected 33", () => {
    const restored = (raw: string) => editorDisplayCssVariables(loadEditorDisplayPreferences(memoryStorage(raw)))["--editor-image-height-percent"];
    expect(restored('{"imagePreviewHeightPercent":33,"lineHeightScale":1.2}')).toBe("compact");
    expect(restored('{"imagePreviewHeightPercent":47}')).toBe("47");
    expect(restored('{"imagePreviewHeightPercent":33,"imagePreviewHeightMode":"percent"}')).toBe("33");
    expect(restored('{"imagePreviewHeightPercent":5,"imagePreviewHeightMode":"percent"}')).toBe("5");
    expect(restored('{"imagePreviewHeightPercent":47,"imagePreviewHeightMode":"compact"}')).toBe("compact");
  });
  it("defaults overview to compressed and restores only supported modes through the same preferences", () => {
    const storage=memoryStorage();
    expect(loadEditorDisplayPreferences(storage).flowOverviewMode).toBe("compressed");
    persistEditorDisplayPreferences({...DEFAULT_EDITOR_DISPLAY_PREFERENCES,flowOverviewMode:"proportional"},storage);
    expect(loadEditorDisplayPreferences(storage).flowOverviewMode).toBe("proportional");
    expect(parseEditorDisplayPreferences('{"flowOverviewMode":"invalid"}').flowOverviewMode).toBe("compressed");
  });
  it("keeps completion enabled for existing preferences, and restores an explicit opt-out", () => {
    const storage = memoryStorage();
    persistEditorDisplayPreferences({ ...DEFAULT_EDITOR_DISPLAY_PREFERENCES, autoCompletion: false }, storage);
    expect(loadEditorDisplayPreferences(storage).autoCompletion).toBe(false);
    expect(parseEditorDisplayPreferences('{}').autoCompletion).toBe(true);
    expect(parseEditorDisplayPreferences('{"autoCompletion":"false"}').autoCompletion).toBe(true);
  });
  it("keeps optional AI source and document paths off by default and restores them through existing preferences", () => {
    const storage = memoryStorage();
    expect(loadEditorDisplayPreferences(storage)).toMatchObject({ showAiTitleOrigin: false, alwaysShowDocumentPath: false });
    persistEditorDisplayPreferences({ ...DEFAULT_EDITOR_DISPLAY_PREFERENCES, showAiTitleOrigin: true, alwaysShowDocumentPath: true }, storage);
    expect(loadEditorDisplayPreferences(storage)).toMatchObject({ showAiTitleOrigin: true, alwaysShowDocumentPath: true });
    expect(parseEditorDisplayPreferences('{"showAiTitleOrigin":"true","alwaysShowDocumentPath":1}')).toMatchObject({ showAiTitleOrigin: false, alwaysShowDocumentPath: false });
  });
  it("restores spacing through the existing storage and safely defaults missing or invalid values", () => {
    const storage = memoryStorage();
    persistEditorDisplayPreferences({ ...DEFAULT_EDITOR_DISPLAY_PREFERENCES, lineHeightScale: 1.35, letterSpacing: 0.08 }, storage);
    expect(loadEditorDisplayPreferences(storage)).toMatchObject({ lineHeightScale: 1.35, letterSpacing: 0.08 });
    for (const invalid of [null, "1.2", -1, 4, {}, []]) {
      expect(parseEditorDisplayPreferences(JSON.stringify({ lineHeightScale: invalid, letterSpacing: invalid })))
        .toMatchObject({ lineHeightScale: 1, letterSpacing: 0 });
    }
    expect(parseEditorDisplayPreferences('{}')).toMatchObject({ lineHeightScale: 1, letterSpacing: 0 });
    expect(parseEditorDisplayPreferences('{"lineHeightScale":0.8,"letterSpacing":-0.04}'))
      .toMatchObject({ lineHeightScale: 0.8, letterSpacing: -0.04 });
  });
  it("restores the statistics toggle without hiding it for old or invalid preferences", () => {
    expect(parseEditorDisplayPreferences('{}').wordCountVisible).toBe(true);
    expect(parseEditorDisplayPreferences('{"wordCountVisible":"false"}').wordCountVisible).toBe(true);
    const storage = memoryStorage();
    persistEditorDisplayPreferences({ ...DEFAULT_EDITOR_DISPLAY_PREFERENCES, wordCountVisible: false }, storage);
    expect(loadEditorDisplayPreferences(storage).wordCountVisible).toBe(false);
  });
  it("defaults new selection options safely and persists them in the existing preferences", () => {
    expect(parseEditorDisplayPreferences('{"fontFamily":"serif"}')).toMatchObject({
      fontFamily: "serif", sidebarSingleClickOpens: true, highlightMatchingSelection: false
    });
    expect(parseEditorDisplayPreferences('{"sidebarSingleClickOpens":"false","highlightMatchingSelection":1}'))
      .toMatchObject({ sidebarSingleClickOpens: true, highlightMatchingSelection: false });
    const storage = memoryStorage();
    persistEditorDisplayPreferences({ ...DEFAULT_EDITOR_DISPLAY_PREFERENCES,
      sidebarSingleClickOpens: false, highlightMatchingSelection: true }, storage);
    expect(loadEditorDisplayPreferences(storage)).toMatchObject({ sidebarSingleClickOpens: false,
      highlightMatchingSelection: true });
  });
  it("uses the standard single view and multiple tabs by default", () => {
    expect(parseEditorDisplayPreferences(null)).toEqual(DEFAULT_EDITOR_DISPLAY_PREFERENCES);
    expect(parseEditorDisplayPreferences("not-json")).toEqual(
      DEFAULT_EDITOR_DISPLAY_PREFERENCES
    );
  });

  it("preserves valid fields and repairs missing or invalid fields", () => {
    expect(parseEditorDisplayPreferences('{"quickIdeaMode":true}')).toEqual({
      ...DEFAULT_EDITOR_DISPLAY_PREFERENCES,
      quickIdeaMode: true,
      quickIdeaTitleVisible: true,
      quickIdeaTopDividerVisible: true,
      multiTabEnabled: true,
      autoDiscardClearedDrafts: true,
      fontScale: 1,
      fontFamily: "system"
    });
    expect(
      parseEditorDisplayPreferences('{"quickIdeaMode":"yes","multiTabEnabled":false}')
    ).toEqual({
      ...DEFAULT_EDITOR_DISPLAY_PREFERENCES,
      quickIdeaMode: false,
      quickIdeaTitleVisible: true,
      quickIdeaTopDividerVisible: true,
      multiTabEnabled: false,
      autoDiscardClearedDrafts: true,
      fontScale: 1,
      fontFamily: "system"
    });
    expect(parseEditorDisplayPreferences(
      '{"fontScale":1.25,"fontFamily":"serif"}'
    )).toMatchObject({ fontScale: 1.25, fontFamily: "serif" });
    expect(parseEditorDisplayPreferences(
      '{"fontScale":9,"fontFamily":"comic"}'
    )).toMatchObject({ fontScale: 1, fontFamily: "system" });
  });

  it("migrates the previous display preference key", () => {
    const storage = memoryStorage(null, '{"quickIdeaMode":true,"multiTabEnabled":false}');
    expect(loadEditorDisplayPreferences(storage)).toEqual({
      ...DEFAULT_EDITOR_DISPLAY_PREFERENCES,
      quickIdeaMode: true,
      quickIdeaTitleVisible: true,
      quickIdeaTopDividerVisible: true,
      multiTabEnabled: false,
      autoDiscardClearedDrafts: true,
      fontScale: 1,
      fontFamily: "system"
    });
  });

  it("round-trips preferences without involving the vault", () => {
    const storage = memoryStorage();
    persistEditorDisplayPreferences(
      {
        quickIdeaMode: true,
        quickIdeaTitleVisible: false,
        quickIdeaTopDividerVisible: false,
        multiTabEnabled: false,
        autoDiscardClearedDrafts: false,
        fontScale: 1.25,
        fontFamily: "serif"
      },
      storage
    );
    expect(loadEditorDisplayPreferences(storage)).toEqual({
      ...DEFAULT_EDITOR_DISPLAY_PREFERENCES,
      quickIdeaMode: true,
      quickIdeaTitleVisible: false,
      quickIdeaTopDividerVisible: false,
      multiTabEnabled: false,
      autoDiscardClearedDrafts: false,
      fontScale: 1.25,
      fontFamily: "serif"
    });
    expect(storage.value()).toBe(
      '{"quickIdeaMode":true,"quickIdeaTitleVisible":false,"quickIdeaTopDividerVisible":false,"multiTabEnabled":false,"autoDiscardClearedDrafts":false,"fontScale":1.25,"fontFamily":"serif"}'
    );
  });

  it("builds editor-only CSS variables without changing the app UI scale", () => {
    expect(editorDisplayCssVariables({
      quickIdeaMode: false,
      quickIdeaTitleVisible: true,
      quickIdeaTopDividerVisible: true,
      multiTabEnabled: true,
      autoDiscardClearedDrafts: true,
      fontScale: 1.4,
      fontFamily: "monospace"
    })).toEqual({
      "--editor-font-size": "22.4px",
      "--editor-line-height-scale": "1",
      "--editor-image-height-percent": "compact",
      "--editor-letter-spacing": "0em",
      "--editor-font-family": '"Cascadia Mono", Consolas, "Microsoft YaHei UI", "Yu Gothic UI", monospace'
    });
  });

  it("steps only through the safe persisted editor scale range", () => {
    expect(stepEditorFontScale(1, 1)).toBe(1.1);
    expect(stepEditorFontScale(1, -1)).toBe(0.9);
    expect(stepEditorFontScale(0.8, -1)).toBe(0.8);
    expect(stepEditorFontScale(1.6, 1)).toBe(1.6);
    expect(stepEditorFontScale(1.02, 1)).toBe(1.1);
  });

  it("moves an earlier version's untouched toolbar to the present default and keeps a chosen one", () => {
    const hidden = (quickToolbarHidden: string[], extra = {}) => parseEditorDisplayPreferences(JSON.stringify({ quickToolbarHidden, ...extra })).quickToolbarHidden;
    const present = DEFAULT_EDITOR_DISPLAY_PREFERENCES.quickToolbarHidden;
    expect(hidden(["more", "pair"])).toEqual(present);
    expect(hidden(["transfer", "more", "pair"])).toEqual(present);
    expect(hidden(["organize", "history", "transfer", "more", "pair"])).toEqual(present);
    expect(hidden(["ai", "more", "pair"])).toEqual(["more", "ai", "pair"]);
    // 0.2.0 kept the flow button off the bar. Left that way it comes back; a bar rearranged by hand stays as it is.
    expect(present).not.toContain("view");
    expect(hidden(["view", "transfer", "history", "organize", "more", "pair"], { toolbarRevision: 2 })).toEqual(present);
    expect(hidden(["view", "transfer", "organize", "more", "pair"], { toolbarRevision: 2 })).toEqual(["view", "transfer", "organize", "more", "pair"]);
    // Taking the button off again leaves exactly that earlier default; from now on that is a choice.
    expect(hidden(["view", "transfer", "history", "organize", "more", "pair"], { toolbarRevision: 3 })).toEqual(["view", "transfer", "history", "organize", "more", "pair"]);
  });

  it("restores custom fonts and toolbar choices while rejecting malformed names and unknown items", () => {
    const preferences = parseEditorDisplayPreferences(JSON.stringify({ fontFamily: "custom", customFontName: "本机字体", quickToolbarHidden: ["ai", "ai", "unknown", "history"] }));
    expect(preferences.customFontName).toBe("本机字体");
    expect(preferences.quickToolbarHidden).toEqual(["history", "ai"]);
    expect(editorDisplayCssVariables(preferences)["--editor-font-family"]).toBe('"本机字体", "Segoe UI", "Microsoft YaHei UI", "Yu Gothic UI", system-ui, sans-serif');
    expect(parseEditorDisplayPreferences(JSON.stringify({ customFontName: "x\nbody" })).customFontName).toBe("");
    const css = editorDisplayCssVariables({ ...preferences, customFontName: 'A";color:red;\\B' });
    expect(css["--editor-font-family"]).toContain('"A\\";color:red;\\\\B",');
  });

  it("gives flows tabs of their own only when asked", () => {
    expect([undefined, "true", true].map(flowTabsEnabled => parseEditorDisplayPreferences(JSON.stringify({ flowTabsEnabled })).flowTabsEnabled)).toEqual([false, false, true]);
  });

  it("defaults draft recycling safely and preserves an explicit disabled choice", () => {
    expect(parseEditorDisplayPreferences('{}').autoDiscardClearedDrafts).toBe(true);
    expect(parseEditorDisplayPreferences('{"autoDiscardClearedDrafts":"false"}').autoDiscardClearedDrafts).toBe(true);
    expect(parseEditorDisplayPreferences('{"autoDiscardClearedDrafts":false}').autoDiscardClearedDrafts).toBe(false);
    expect(parseEditorDisplayPreferences('{"autoDiscardClearedDrafts":true}').autoDiscardClearedDrafts).toBe(true);
  });
});
