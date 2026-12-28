import { describe, expect, it } from "vitest";
import {
  createLibraryRenameFilter,
  createVaultChangeFilter,
  parseWorkspaceWindowLabel,
  parseWorkspaceWindowRequest,
  shouldCreateBlankWorkspaceDocument,
  type LibraryRenamedPayload,
  type VaultChangePayload,
  type WindowLibraryContext
} from "./windowing";

const LOCAL_WINDOW_ID = "018f0000-0000-7000-8000-000000000011";
const REMOTE_WINDOW_ID = "018f0000-0000-7000-8000-000000000012";
const LIBRARY_ID = "018f0000-0000-7000-8000-000000000101";

function context(overrides: Partial<WindowLibraryContext> = {}): WindowLibraryContext {
  return {
    windowId: LOCAL_WINDOW_ID,
    libraryId: LIBRARY_ID,
    libraryName: "测试库",
    libraryPath: "C:\\测试库.idea-vault",
    bindingGeneration: 7,
    ...overrides
  };
}

function change(overrides: Partial<VaultChangePayload> = {}): VaultChangePayload {
  return {
    libraryId: LIBRARY_ID,
    sourceWindowUuid: REMOTE_WINDOW_ID,
    sourceWindowLabel: `workspace-${REMOTE_WINDOW_ID}`,
    targetBindingGeneration: 7,
    sequence: 1,
    documentId: null,
    kind: "library",
    ...overrides
  };
}

describe("complete workspace window request parsing", () => {
  it("uses a document only as optional initial content", () => {
    const id = "018f0000-0000-7000-8000-000000000001";
    expect(parseWorkspaceWindowRequest(`?window=workspace&initialDocumentId=${id}`)).toBe(id);
    expect(parseWorkspaceWindowRequest(`?initialDocumentId=${id}`)).toBeNull();
    expect(parseWorkspaceWindowRequest("?window=workspace&initialDocumentId=not-a-uuid")).toBeNull();
    expect(parseWorkspaceWindowRequest("?window=workspace")).toBeNull();
  });

  it("recognizes a one-time blank-document request only for a workspace window", () => {
    expect(shouldCreateBlankWorkspaceDocument("?window=workspace&newDocument=1")).toBe(true);
    expect(shouldCreateBlankWorkspaceDocument("?window=workspace&newDocument=0")).toBe(false);
    expect(shouldCreateBlankWorkspaceDocument("?newDocument=1")).toBe(false);
  });

  it("derives an independent window UUID from the Tauri label", () => {
    const id = "018f0000-0000-7000-8000-000000000001";
    expect(parseWorkspaceWindowLabel(`workspace-${id}`)).toBe(id);
    expect(parseWorkspaceWindowLabel(`document-${id}`)).toBeNull();
    expect(parseWorkspaceWindowLabel("main")).toBeNull();
    expect(parseWorkspaceWindowLabel("workspace-invalid")).toBeNull();
  });
});

describe("library rename event filtering", () => {
  const renamed = (overrides: Partial<LibraryRenamedPayload> = {}): LibraryRenamedPayload => ({
    libraryId: LIBRARY_ID,
    name: "改名后的库",
    targetBindingGeneration: 7,
    ...overrides
  });

  it("accepts only the bound library generation and a valid normalized name", () => {
    const shouldAccept = createLibraryRenameFilter(context());
    expect(shouldAccept(renamed())).toBe(true);
    expect(shouldAccept(renamed({ libraryId: "018f0000-0000-7000-8000-000000000102" }))).toBe(false);
    expect(shouldAccept(renamed({ targetBindingGeneration: 8 }))).toBe(false);
    expect(shouldAccept(renamed({ name: "  未归一  " }))).toBe(false);
    expect(shouldAccept(renamed({ name: `控制${String.fromCharCode(0)}字符` }))).toBe(false);
    expect(shouldAccept(renamed({ name: "名".repeat(81) }))).toBe(false);
  });
});

describe("library-scoped window change filtering", () => {
  it("accepts only the current library and binding generation", () => {
    expect(createVaultChangeFilter(context())(change())).toBe(true);
    expect(
      createVaultChangeFilter(context())(
        change({ libraryId: "018f0000-0000-7000-8000-000000000102" })
      )
    ).toBe(false);
    expect(
      createVaultChangeFilter(context())(change({ targetBindingGeneration: 6 }))
    ).toBe(false);
  });

  it("excludes the source window and rejects malformed source identities", () => {
    expect(
      createVaultChangeFilter(context())(change({ sourceWindowUuid: LOCAL_WINDOW_ID }))
    ).toBe(false);
    expect(
      createVaultChangeFilter(context())(change({ sourceWindowUuid: "not-a-uuid" }))
    ).toBe(false);
  });

  it("drops duplicate and late events while accepting a newer sequence", () => {
    const shouldAccept = createVaultChangeFilter(context());
    expect(shouldAccept(change({ sequence: 8 }))).toBe(true);
    expect(shouldAccept(change({ sequence: 8 }))).toBe(false);
    expect(shouldAccept(change({ sequence: 7 }))).toBe(false);
    expect(shouldAccept(change({ sequence: 9 }))).toBe(true);
    expect(shouldAccept(change({ sequence: Number.MAX_SAFE_INTEGER + 1 }))).toBe(false);
  });
});
