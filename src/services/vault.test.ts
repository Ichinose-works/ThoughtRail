import { beforeEach, describe, expect, it, vi } from "vitest";

const { invokeMock } = vi.hoisted(() => ({
  invokeMock: vi.fn()
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: invokeMock
}));

import {
  assignVaultDocumentToAggregate,
  autoAssignVaultDocumentToAggregate,
  clearVaultImagePreviewUrls,
  completeVaultAiJob,
  createVaultAggregateFolder,
  deleteVaultAiQueueHistory,
  deleteVaultAggregateFolder,
  exportMarkdownScope,
  failVaultAiJob,
  getVaultAggregateSnapshot,
  importTextFolder,
  importVaultImage,
  loadVaultImagePreviewUrl,
  moveVaultAggregateTreeItem,
  moveVaultLibraryTreeItem,
  removeVaultDocumentFromAggregate,
  replaceVaultDocumentsAtomically,
  renameVaultAggregateFolder,
  reorderVaultAggregateDocuments,
  reorderVaultFolders,
  runDailyVaultEmbeddingMaintenance,
  redoVaultCreatedFolder,
  restoreDocumentRevision,
  restoreTrashedVaultDocumentsChecked,
  retrashVaultDocumentsChecked,
  setVaultAggregateCapacity,
  setVaultAggregateSortMode,
  undoVaultCreatedFolder,
  undoVaultDocumentTitle,
  undoVaultFolderRename,
  undoVaultLibraryTreeScopes
} from "./vault";

describe("vault command DTOs", () => {
  beforeEach(() => {
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      value: vi.fn(() => "blob:thoughtrail-image")
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      value: vi.fn()
    });
    clearVaultImagePreviewUrls();
    invokeMock.mockReset();
    invokeMock.mockResolvedValue({});
  });

  it("loads verified image bytes once and revokes the window-local Blob URL", async () => {
    invokeMock.mockResolvedValue(new Uint8Array([137, 80, 78, 71]).buffer);
    const asset = {
      id: "018f0000-0000-7000-8000-000000000001",
      sha256: "image-hash",
      relativePath: "assets/01/8f/image.png",
      mimeType: "image/png",
      sizeBytes: 4,
      createdAt: 1
    };

    const [first, second] = await Promise.all([
      loadVaultImagePreviewUrl(asset),
      loadVaultImagePreviewUrl(asset)
    ]);

    expect(first).toBe("blob:thoughtrail-image");
    expect(second).toBe(first);
    expect(invokeMock).toHaveBeenCalledTimes(1);
    expect(invokeMock).toHaveBeenCalledWith("read_image_asset", { diagnostic: { requestId: expect.any(String), sentAtMs: expect.any(Number) },
      input: { id: asset.id }
    }, undefined);
    expect(URL.createObjectURL).toHaveBeenCalledWith(expect.any(Blob));

    clearVaultImagePreviewUrls();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith(first);
  });

  it("revokes an image URL that finishes loading after its window cache was cleared", async () => {
    let finishRead!: (value: ArrayBuffer) => void;
    invokeMock.mockReturnValue(new Promise<ArrayBuffer>((resolve) => {
      finishRead = resolve;
    }));
    const asset = {
      id: "018f0000-0000-7000-8000-000000000002",
      sha256: "late-image-hash",
      relativePath: "assets/01/8f/late.png",
      mimeType: "image/png",
      sizeBytes: 4,
      createdAt: 2
    };

    const loading = loadVaultImagePreviewUrl(asset);
    clearVaultImagePreviewUrls();
    finishRead(new Uint8Array([137, 80, 78, 71]).buffer);

    await expect(loading).rejects.toThrow("已关闭或切换");
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:thoughtrail-image");
  });

  it("previews an explicitly supplied duplicate before a new public document saves its reference", async () => {
    vi.stubGlobal("FileReader", class {
      result = "data:image/png;base64,iVBORw==";
      onload?: () => void;
      readAsDataURL() { this.onload?.(); }
    });
    try {
      const asset = { id: "shared", sha256: "hash", mimeType: "image/png", relativePath: "assets/image.png", sizeBytes: 4, createdAt: 1 };
      invokeMock.mockResolvedValueOnce(asset);
      const file = Object.assign(new Blob([new Uint8Array([137, 80, 78, 71])]), { name: "再插入.png" }) as File;
      await expect(importVaultImage(file)).resolves.toEqual(asset);
      await expect(loadVaultImagePreviewUrl(asset)).resolves.toBe("blob:thoughtrail-image");
      expect(invokeMock.mock.calls.map(([command]) => command)).toEqual(["import_image_asset"]);
      clearVaultImagePreviewUrls();
      expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:thoughtrail-image");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("sends the claimed attempt when completing a job", async () => {
    const result = { candidate: { title: "新标题" } };

    await completeVaultAiJob("job-id", 3, result);

    expect(invokeMock).toHaveBeenCalledWith("complete_ai_job", { diagnostic: { requestId: expect.any(String), sentAtMs: expect.any(Number) },
      input: { id: "job-id", attemptCount: 3, result }
    }, undefined);
  });

  it("keeps every optimistic body snapshot in an atomic batch replacement request", async () => {
    await replaceVaultDocumentsAtomically([
      { documentId: "document-a", expectedBody: "旧文 A", newBody: "新文 A" },
      { documentId: "document-b", expectedBody: "旧文 B", newBody: "新文 B" }
    ]);

    expect(invokeMock).toHaveBeenCalledWith("replace_documents_atomically", { diagnostic: { requestId: expect.any(String), sentAtMs: expect.any(Number) },
      input: {
        documents: [
          { documentId: "document-a", expectedBody: "旧文 A", newBody: "新文 A" },
          { documentId: "document-b", expectedBody: "旧文 B", newBody: "新文 B" }
        ]
      }
    }, undefined);
  });

  it("sends the body seen in history preview as an optimistic restore guard", async () => {
    invokeMock.mockResolvedValue({
      id: "document-id",
      title: "历史标题",
      body: "历史正文",
      folderId: "inbox",
      documentType: "未分类",
      tags: []
    });

    await restoreDocumentRevision("document-id", "revision-id", "确认时正文");

    expect(invokeMock).toHaveBeenCalledWith("restore_revision", { diagnostic: { requestId: expect.any(String), sentAtMs: expect.any(Number) },
      input: {
        documentId: "document-id",
        revisionId: "revision-id",
        expectedBody: "确认时正文"
      }
    }, undefined);
  });

  it("sends the local calendar day with a daily embedding maintenance request", async () => {
    await runDailyVaultEmbeddingMaintenance(
      "http://127.0.0.1:11434",
      "embeddinggemma",
      "2026-09-01"
    );

    expect(invokeMock.mock.calls[0][0]).toBe("run_daily_embedding_maintenance");
    expect(invokeMock.mock.calls[0][1].input).toEqual({
        baseUrl: "http://127.0.0.1:11434",
        model: "embeddinggemma",
        localDate: "2026-09-01"
    });
  });

  it("sends the claimed attempt when failing or interrupting a job", async () => {
    await failVaultAiJob("job-id", 4, "窗口已关闭");

    expect(invokeMock).toHaveBeenCalledWith("fail_ai_job", { diagnostic: { requestId: expect.any(String), sentAtMs: expect.any(Number) },
      input: { id: "job-id", attemptCount: 4, error: "窗口已关闭" }
    }, undefined);
  });

  it("sends an explicit bounded job set when deleting terminal AI queue history", async () => {
    await deleteVaultAiQueueHistory(["job-a", "job-b"]);

    expect(invokeMock).toHaveBeenCalledWith("delete_ai_queue_history", { diagnostic: { requestId: expect.any(String), sentAtMs: expect.any(Number) },
      input: { jobIds: ["job-a", "job-b"] }
    }, undefined);
  });

  it("preserves the nullable parent boundary when reordering sibling folders", async () => {
    const orderedFolderIds = ["folder-b", "folder-a"];

    await reorderVaultFolders(null, orderedFolderIds);
    await reorderVaultFolders("parent-folder", orderedFolderIds);

    expect(invokeMock).toHaveBeenNthCalledWith(1, "reorder_folders", { diagnostic: { requestId: expect.any(String), sentAtMs: expect.any(Number) },
      input: { parentId: null, orderedFolderIds }
    }, undefined);
    expect(invokeMock).toHaveBeenNthCalledWith(2, "reorder_folders", { diagnostic: { requestId: expect.any(String), sentAtMs: expect.any(Number) },
      input: { parentId: "parent-folder", orderedFolderIds }
    }, undefined);
  });

  it("keeps recursive folder import parent optional instead of flattening into inbox", async () => {
    await importTextFolder(null, false);
    await importTextFolder("parent-folder", true);

    expect(invokeMock).toHaveBeenNthCalledWith(1, "import_text_folder", { diagnostic: { requestId: expect.any(String), sentAtMs: expect.any(Number) },
      input: { parentFolderId: null, allowDuplicates: false }
    }, undefined);
    expect(invokeMock).toHaveBeenNthCalledWith(2, "import_text_folder", { diagnostic: { requestId: expect.any(String), sentAtMs: expect.any(Number) },
      input: { parentFolderId: "parent-folder", allowDuplicates: true }
    }, undefined);
  });

  it("keeps readable export scopes explicit, including aggregate root and whole library", async () => {
    await exportMarkdownScope({ kind: "folder", id: "folder-a" });
    await exportMarkdownScope({ kind: "aggregate", id: null });
    await exportMarkdownScope({ kind: "tag", id: "列车" });
    await exportMarkdownScope({ kind: "library" });

    expect(invokeMock).toHaveBeenNthCalledWith(1, "export_markdown_scope", {
      input: { kind: "folder", id: "folder-a", convertExtensions: true, includeSetAside: false }
    });
    expect(invokeMock).toHaveBeenNthCalledWith(2, "export_markdown_scope", {
      input: { kind: "aggregate", id: null, convertExtensions: true, includeSetAside: false }
    });
    expect(invokeMock).toHaveBeenNthCalledWith(3, "export_markdown_scope", {
      input: { kind: "tag", id: "列车", convertExtensions: true, includeSetAside: false }
    });
    expect(invokeMock).toHaveBeenNthCalledWith(4, "export_markdown_scope", {
      input: { kind: "library", id: undefined, convertExtensions: true, includeSetAside: false }
    });
  });

  it("sends one complete mixed child order for an atomic library tree move", async () => {
    const item = { kind: "document" as const, id: "document-a" };
    const orderedItems = [
      { kind: "folder" as const, id: "folder-a" },
      item,
      { kind: "document" as const, id: "document-b" }
    ];

    await moveVaultLibraryTreeItem(item, "target-folder", orderedItems);

    expect(invokeMock).toHaveBeenCalledWith("move_library_tree_item", { diagnostic: { requestId: expect.any(String), sentAtMs: expect.any(Number) },
      input: {
        item,
        targetParentId: "target-folder",
        orderedItems
      }
    }, undefined);
  });

  it("keeps every checked sidebar undo precondition in the command DTO", async () => {
    const scopes = {
      expectedScopes: [{
        parentId: "target-folder",
        sortMode: "manual" as const,
        orderedItems: [{ kind: "document" as const, id: "document-a" }]
      }],
      restoreScopes: [{
        parentId: "source-folder",
        sortMode: "updated" as const,
        orderedItems: [{ kind: "document" as const, id: "document-a" }]
      }]
    };
    const folderRename = {
      folderId: "folder-a",
      expectedName: "新名",
      expectedParentId: null,
      expectedUpdatedAt: 12,
      restoreName: "旧名"
    };
    const title = {
      documentId: "document-a",
      expectedTitle: "新标题",
      expectedTitleOrigin: "manual" as const,
      expectedTitleLocked: true,
      expectedUpdatedAt: 13,
      restoreTitle: "旧标题",
      restoreTitleOrigin: "manual" as const,
      restoreTitleLocked: true
    };
    const createdFolder = {
      folderId: "folder-b",
      expectedName: "空文件夹",
      expectedParentId: "folder-a",
      expectedUpdatedAt: 14
    };
    const trashVersions = [{ documentId: "document-a", expectedUpdatedAt: 15 }];
    const recreateFolder = {
      folder: {
        id: "folder-b",
        name: "空文件夹",
        parentId: "folder-a",
        sortMode: "manual" as const,
        treeRank: 2,
        createdAt: 10
      },
      expectedParentScope: {
        parentId: "folder-a",
        sortMode: "manual" as const,
        orderedItems: []
      }
    };

    invokeMock
      .mockResolvedValueOnce({ restoredScopeCount: 1 })
      .mockResolvedValueOnce({ id: "folder-a" })
      .mockResolvedValueOnce({ id: "document-a", updatedAt: 13 })
      .mockResolvedValueOnce({ folderId: "folder-b", expectedParentScope: recreateFolder.expectedParentScope })
      .mockResolvedValueOnce({ id: "folder-b" })
      .mockResolvedValueOnce([{ id: "document-a", updatedAt: 15 }])
      .mockResolvedValueOnce([{ id: "document-a", updatedAt: 16 }]);

    await undoVaultLibraryTreeScopes(scopes);
    await undoVaultFolderRename(folderRename);
    await undoVaultDocumentTitle(title);
    await undoVaultCreatedFolder(createdFolder);
    await redoVaultCreatedFolder(recreateFolder);
    await restoreTrashedVaultDocumentsChecked(trashVersions);
    await retrashVaultDocumentsChecked(trashVersions);

    expect(invokeMock).toHaveBeenNthCalledWith(1, "undo_library_tree_scopes", { diagnostic: { requestId: expect.any(String), sentAtMs: expect.any(Number) }, input: scopes }, undefined);
    expect(invokeMock).toHaveBeenNthCalledWith(2, "undo_folder_rename", { diagnostic: { requestId: expect.any(String), sentAtMs: expect.any(Number) }, input: folderRename }, undefined);
    expect(invokeMock).toHaveBeenNthCalledWith(3, "undo_document_title", { diagnostic: { requestId: expect.any(String), sentAtMs: expect.any(Number) }, input: title }, undefined);
    expect(invokeMock).toHaveBeenNthCalledWith(4, "undo_created_folder", { diagnostic: { requestId: expect.any(String), sentAtMs: expect.any(Number) }, input: createdFolder }, undefined);
    expect(invokeMock).toHaveBeenNthCalledWith(5, "redo_created_folder", { diagnostic: { requestId: expect.any(String), sentAtMs: expect.any(Number) },
      input: recreateFolder
    }, undefined);
    expect(invokeMock).toHaveBeenNthCalledWith(6, "restore_trashed_documents_checked", { diagnostic: { requestId: expect.any(String), sentAtMs: expect.any(Number) },
      input: { documents: trashVersions }
    }, undefined);
    expect(invokeMock).toHaveBeenNthCalledWith(7, "retrash_documents_checked", { diagnostic: { requestId: expect.any(String), sentAtMs: expect.any(Number) },
      input: { documents: trashVersions }
    }, undefined);
  });

  it("keeps aggregate-folder creation distinct from legacy saved collections", async () => {
    await getVaultAggregateSnapshot();
    await createVaultAggregateFolder(null);
    await createVaultAggregateFolder("自定义总集", "parent-folder");
    await renameVaultAggregateFolder("aggregate-folder", "改名后的总集");
    await deleteVaultAggregateFolder("aggregate-folder");

    expect(invokeMock).toHaveBeenNthCalledWith(1, "get_aggregate_snapshot", {diagnostic: expect.objectContaining({requestId:expect.any(String)})}, undefined);
    expect(invokeMock).toHaveBeenNthCalledWith(2, "create_aggregate_folder", { diagnostic: { requestId: expect.any(String), sentAtMs: expect.any(Number) },
      input: { name: null, parentId: null }
    }, undefined);
    expect(invokeMock).toHaveBeenNthCalledWith(3, "create_aggregate_folder", { diagnostic: { requestId: expect.any(String), sentAtMs: expect.any(Number) },
      input: { name: "自定义总集", parentId: "parent-folder" }
    }, undefined);
    expect(invokeMock).toHaveBeenNthCalledWith(4, "rename_aggregate_folder", { diagnostic: { requestId: expect.any(String), sentAtMs: expect.any(Number) },
      input: { id: "aggregate-folder", name: "改名后的总集" }
    }, undefined);
    expect(invokeMock).toHaveBeenNthCalledWith(5, "delete_aggregate_folder", { diagnostic: { requestId: expect.any(String), sentAtMs: expect.any(Number) },
      input: { id: "aggregate-folder" }
    }, undefined);
  });

  it("uses explicit aggregate DTOs for capacity and one-document second ownership", async () => {
    await setVaultAggregateCapacity(32);
    await assignVaultDocumentToAggregate("document-a", "aggregate-folder");
    await autoAssignVaultDocumentToAggregate("document-b");
    await removeVaultDocumentFromAggregate("document-a");

    expect(invokeMock).toHaveBeenNthCalledWith(1, "set_aggregate_capacity", { diagnostic: { requestId: expect.any(String), sentAtMs: expect.any(Number) },
      input: { capacityLimit: 32 }
    }, undefined);
    expect(invokeMock).toHaveBeenNthCalledWith(2, "assign_document_to_aggregate", { diagnostic: { requestId: expect.any(String), sentAtMs: expect.any(Number) },
      input: { documentId: "document-a", folderId: "aggregate-folder" }
    }, undefined);
    expect(invokeMock).toHaveBeenNthCalledWith(3, "auto_assign_document_to_aggregate", { diagnostic: { requestId: expect.any(String), sentAtMs: expect.any(Number) },
      input: { id: "document-b" }
    }, undefined);
    expect(invokeMock).toHaveBeenNthCalledWith(4, "remove_document_from_aggregate", { diagnostic: { requestId: expect.any(String), sentAtMs: expect.any(Number) },
      input: { id: "document-a" }
    }, undefined);
  });

  it("keeps aggregate sorting scoped to the fixed root or one aggregate folder", async () => {
    await setVaultAggregateSortMode(null, "updated");
    await setVaultAggregateSortMode("aggregate-folder", "title");
    await reorderVaultAggregateDocuments("aggregate-folder", ["document-b", "document-a"]);

    expect(invokeMock).toHaveBeenNthCalledWith(1, "set_aggregate_sort_mode", { diagnostic: { requestId: expect.any(String), sentAtMs: expect.any(Number) },
      input: { folderId: null, sortMode: "updated" }
    }, undefined);
    expect(invokeMock).toHaveBeenNthCalledWith(2, "set_aggregate_sort_mode", { diagnostic: { requestId: expect.any(String), sentAtMs: expect.any(Number) },
      input: { folderId: "aggregate-folder", sortMode: "title" }
    }, undefined);
    expect(invokeMock).toHaveBeenNthCalledWith(3, "reorder_aggregate_documents", { diagnostic: { requestId: expect.any(String), sentAtMs: expect.any(Number) },
      input: {
        folderId: "aggregate-folder",
        orderedDocumentIds: ["document-b", "document-a"]
      }
    }, undefined);
  });

  it("sends one authoritative mixed target order for aggregate tree moves", async () => {
    const item = { kind: "document" as const, id: "document-a" };
    const orderedItems = [
      { kind: "folder" as const, id: "aggregate-child" },
      item
    ];

    await moveVaultAggregateTreeItem(
      item,
      "aggregate-source",
      "aggregate-target",
      orderedItems
    );

    expect(invokeMock).toHaveBeenCalledWith("move_aggregate_tree_item", { diagnostic: { requestId: expect.any(String), sentAtMs: expect.any(Number) },
      input: {
        item,
        expectedSourceParentId: "aggregate-source",
        targetParentId: "aggregate-target",
        orderedItems
      }
    }, undefined);
  });
});
