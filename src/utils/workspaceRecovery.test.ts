// @vitest-environment jsdom
import { beforeEach, expect, it } from "vitest";
import { DEFAULT_EDITOR_DISPLAY_PREFERENCES } from "./editorDisplayPreferences";
import { parseWorkspaceRecovery, workspaceForTargetDocument, type WorkspaceRecovery } from "./workspaceRecovery";
import { SidebarExpansionSession, publishSidebarWindowSeed } from "./sidebarExpansionPreferences";
const library = "11111111-1111-4111-8111-111111111111";
const childId = "22222222-2222-4222-8222-222222222222";
const state: WorkspaceRecovery = {
  sidebarHidden: true, sidebarWidth: 330, sidebarScrollTop: 700, display: { ...DEFAULT_EDITOR_DISPLAY_PREFERENCES, quickIdeaMode: true, fontScale: 1.25, lineHeightScale: 1.3, letterSpacing: 0.07 },
  viewMode: "flow", activeDocumentId: "doc", activeFolderId: "recent", pinnedIds: ["doc"], flowPlaces: ["recent", "tag:夜班"],
  documentViews: [{ documentId: "doc", anchor: 3, head: 5, scrollTop: 72, updatedAt: 1 }],
  flowAnchor: { key: "recent:updated::all", anchor: { documentId: "doc", anchorOffset: 30 } }
};
beforeEach(() => localStorage.clear());
it("explicit document windows inherit presentation but discard unrelated tabs and views", () => {
  const parent = { ...state, display: { ...state.display, multiTabEnabled: true } };
  const child = workspaceForTargetDocument(parent, "target")!;
  expect(child).toMatchObject({ sidebarHidden: true, sidebarWidth: 330, activeDocumentId: "target",
    viewMode: "single", pinnedIds: ["target"], documentViews: [], flowPlaces: [], flowAnchor: null });
  expect(child.display).toEqual(parent.display);
  expect(parent.pinnedIds).toEqual(["doc"]);
  expect(workspaceForTargetDocument(parent, null)).toBe(parent);
});
it("consumes a complete seed synchronously before editor mount, then changes independently", () => {
  const parent = new SidebarExpansionSession(library);
  parent.reconcile({ folders: [], documents: [], aggregate: null }, "recent");
  parent.captureWorkspace(state);
  publishSidebarWindowSeed(childId, parent);
  const child = new SidebarExpansionSession(library, undefined, childId);
  expect(child.initialWorkspace()).toEqual(state);
  child.rememberScrollTop(0);
  expect(parent.getScrollTop()).toBe(700);
  expect(new SidebarExpansionSession(library, undefined, childId).initialWorkspace()).toEqual(state);
  child.captureWorkspace({ ...state, sidebarHidden: false, display: { ...state.display, lineHeightScale: 0.9, letterSpacing: 0 } });
  expect(parent.exportSnapshot()?.workspace?.sidebarHidden).toBe(true);
  expect(parent.exportSnapshot()?.workspace?.display).toMatchObject({ lineHeightScale: 1.3, letterSpacing: 0.07 });
});

it("passes a frozen creation target only to the matching library without mutating the parent's recovery", () => {
  const creationChildId = "33333333-3333-4333-8333-333333333333";
  const parent = new SidebarExpansionSession(library);
  parent.reconcile({ folders: [], documents: [], aggregate: null }, "recent");
  parent.captureWorkspace({ ...state, lastOrdinaryFolderId: "ordinary" });
  publishSidebarWindowSeed(creationChildId, parent, localStorage, Date.now(), "frozen-target");
  parent.captureWorkspace({ ...state, activeFolderId: "later-navigation" });
  const child = new SidebarExpansionSession(library, undefined, creationChildId);
  expect(child.initialWorkspace()).toMatchObject({ newDocumentFolderId: "frozen-target", lastOrdinaryFolderId: "ordinary" });
  expect(parent.initialWorkspace()?.newDocumentFolderId).toBeUndefined();
  expect(new SidebarExpansionSession(childId, undefined, creationChildId).initialWorkspace()).toBeUndefined();
});
it("restores the last successful close, rolls back a rejected close and isolates library IDs", async () => {
  const a = new SidebarExpansionSession(library);
  a.reconcile({ folders: [], documents: [], aggregate: null }, "recent");
  a.captureWorkspace(state);
  await a.closeWindow(async () => undefined);
  const b = new SidebarExpansionSession(library);
  b.reconcile({ folders: [], documents: [], aggregate: null }, "recent");
  b.captureWorkspace({ ...state, sidebarWidth: 420 });
  await expect(b.closeWindow(async () => { throw new Error("close failed"); })).rejects.toThrow();
  expect(new SidebarExpansionSession(library).initialWorkspace()?.sidebarWidth).toBe(330);
  await b.closeWindow(async () => undefined);
  expect(new SidebarExpansionSession(library).initialWorkspace()?.sidebarWidth).toBe(420);
  expect(new SidebarExpansionSession(childId).initialWorkspace()).toBeUndefined();
});
it("rejects malformed recovery data without requiring document or preference changes", () => {
  expect(parseWorkspaceRecovery({ ...state, documentViews: [{ anchor: NaN }] })).toBeUndefined();
  expect(parseWorkspaceRecovery({ ...state, viewMode: "unknown" })).toBeUndefined();
  expect(parseWorkspaceRecovery(state)?.flowPlaces).toEqual(["recent", "tag:夜班"]);
  expect(parseWorkspaceRecovery({ ...state, flowPlaces: [1] })).toMatchObject({ pinnedIds: ["doc"] });
});

it("retains content anchors through the existing per-library close record and drops only malformed anchors", async () => {
  const anchor = { position: 80, offset: -100, image: true, imageRatio: .2 };
  const session = new SidebarExpansionSession(library);
  session.reconcile({ folders: [], documents: [], aggregate: null }, "recent");
  session.captureWorkspace({ ...state, documentViews: [{ ...state.documentViews[0], scrollAnchor: anchor }],
    flowAnchor: { key: "recent", anchor: { documentId: "doc", anchorOffset: -100, bodyAnchor: anchor } } });
  await session.closeWindow(async () => undefined);
  const recovered = new SidebarExpansionSession(library).initialWorkspace();
  expect(recovered?.documentViews[0].scrollAnchor).toEqual(anchor);
  expect(recovered?.flowAnchor?.anchor.bodyAnchor).toEqual(anchor);
  expect(parseWorkspaceRecovery({ ...state, documentViews: [{ ...state.documentViews[0], scrollAnchor: { position: -1 } }] })?.documentViews[0].scrollAnchor).toBeUndefined();
});

it("restores a negative flow anchor when the viewport starts inside a long card", async () => {
  const session = new SidebarExpansionSession(library);
  session.reconcile({ folders: [], documents: [], aggregate: null }, "recent");
  const flowAnchor = { key: "recent:updated::all", anchor: { documentId: "doc", anchorOffset: -240 } };
  session.captureWorkspace({ ...state, flowAnchor });
  await session.closeWindow(async () => undefined);
  expect(new SidebarExpansionSession(library).initialWorkspace()?.flowAnchor).toEqual(flowAnchor);
  expect(parseWorkspaceRecovery({ ...state, flowAnchor: {
    ...flowAnchor, anchor: { documentId: "doc", anchorOffset: NaN }
  } })?.flowAnchor).toBeNull();
});
