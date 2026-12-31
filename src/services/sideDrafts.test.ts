// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import {
  displacedSideWrites, editSide, flushSideDraftWrite, forgetCleanSideWrites, saveSideConflictAsCopy,
  type SideDraft, type SideDrafts
} from "./sideDrafts";

vi.mock("@tauri-apps/api/core", () => ({invoke: vi.fn()}));
const scope = {libraryId:"test-library", documentId:"owner"};
const draft: SideDraft = {id:"first",name:"草稿 1",body:"",revision:1};
const noneOpen: SideDrafts = {drafts:[], archived:[], lastUsedId:null, separators:true};

beforeEach(() => { vi.mocked(invoke).mockReset(); });
afterEach(() => { forgetCleanSideWrites(scope); });

it("records a real edit undone before autosave, including when the panel unmounts", async () => {
  vi.mocked(invoke).mockResolvedValue(draft);
  editSide(scope,draft,"");
  await flushSideDraftWrite(scope,draft.id);
  expect(invoke).not.toHaveBeenCalled();
  editSide(scope,draft,"一");
  editSide(scope,draft,"");
  forgetCleanSideWrites(scope);
  await expect(flushSideDraftWrite(scope,draft.id)).resolves.toBe(true);
  expect(invoke).toHaveBeenCalledExactlyOnceWith("save_side_draft",{
    ...scope,sideId:draft.id,expectedRevision:1,body:""
  });
  await flushSideDraftWrite(scope,draft.id);
  expect(invoke).toHaveBeenCalledTimes(1);
});

it("keeps unsaved input recoverable when another window archives or deletes the target", async () => {
  vi.mocked(invoke).mockRejectedValueOnce(new Error("侧稿已移走"));
  editSide(scope,draft,"保留这段文字");
  await expect(flushSideDraftWrite(scope,draft.id)).resolves.toBe(false);
  expect(displacedSideWrites(scope,noneOpen)).toEqual([{id:draft.id,name:draft.name}]);
  vi.mocked(invoke).mockResolvedValueOnce({state:noneOpen,affectedId:"copy",main:null,transferToken:null});
  await saveSideConflictAsCopy(scope,draft.id,body => body);
  expect(invoke).toHaveBeenLastCalledWith("mutate_side_draft",{
    ...scope,action:{kind:"create",name:"草稿 1（本窗副本）",body:"保留这段文字"}
  });
  expect(displacedSideWrites(scope,noneOpen)).toEqual([]);
});
