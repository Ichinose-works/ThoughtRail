import { beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { registerWindowDocuments, replaceWindowDocument, stageDocumentWindowClose } from "./documentLifecycle";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
beforeEach(() => vi.clearAllMocks());

it("waits for pending registration before replacing just the leaving document", async () => {
  let registered!: () => void;
  vi.mocked(invoke).mockImplementationOnce(() => new Promise<void>(resolve => { registered = resolve; }) as never)
    .mockResolvedValueOnce({ deletedIds: ["first-draft"], warnings: [] });
  const first = registerWindowDocuments(["first-draft", "other-open"]);
  const replacement = replaceWindowDocument("first-draft", ["other-open", "target"], true);
  await vi.waitFor(() => expect(vi.mocked(invoke).mock.calls).toHaveLength(1));
  registered();
  await first;
  expect(await replacement).toEqual({ deletedIds: ["first-draft"], warnings: [] });
  const calls = vi.mocked(invoke).mock.calls;
  expect(calls.map(([command]) => command)).toEqual(["register_open_documents", "register_open_documents"]);
  const previous = calls[0][1] as { input: { sequence: number } };
  expect(calls[1][1]).toMatchObject({ input: {
    documentIds: ["other-open", "target"], closingDocumentId: "first-draft", discard: true,
    sequence: previous.input.sequence + 1
  } });
});

it("reports target failure without acknowledging a close and permits a later valid retry", async () => {
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "record_frontend_timing") return undefined;
    if ((args as {input:{documentIds:string[]}}).input.documentIds.includes("missing")) throw new Error("目标不存在");
    return { deletedIds: [], warnings: [] };
  });
  await expect(replaceWindowDocument("origin", ["missing"], true)).rejects.toThrow("目标不存在");
  await expect(replaceWindowDocument("origin", ["valid"], false)).resolves.toEqual({ deletedIds: [], warnings: [] });
  expect(vi.mocked(invoke).mock.calls.filter(([name]) => name === "register_open_documents")[1][1]).toMatchObject({ input: {
    documentIds: ["valid"], closingDocumentId: "origin", discard: false
  } });
});

it("ordinary tab activation carries no close intention", async () => {
  vi.mocked(invoke).mockResolvedValue(undefined);
  await registerWindowDocuments(["origin", "preview", "pinned"]);
  expect(vi.mocked(invoke).mock.calls[0][1]).toMatchObject({ input: {
    documentIds: ["origin", "preview", "pinned"], sequence: expect.any(Number)
  } });
});

it("marks only an Alt preview and promotes it explicitly without a close intention", async () => {
  vi.mocked(invoke).mockResolvedValue({ deletedIds: [], warnings: [] });
  await registerWindowDocuments(["origin", "peek"], ["peek"]);
  await registerWindowDocuments(["origin", "peek"]);
  expect(vi.mocked(invoke).mock.calls[0][1]).toMatchObject({ input: {
    documentIds: ["origin", "peek"], temporaryPreviewIds: ["peek"], sequence: expect.any(Number)
  } });
  expect(vi.mocked(invoke).mock.calls[1][1]).toMatchObject({ input: {
    documentIds: ["origin", "peek"], sequence: expect.any(Number)
  } });
});

it("the window close waits for the navigation receipt on the same IPC channel", async () => {
  let complete!: (value: unknown) => void;
  vi.mocked(invoke).mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }) as never)
    .mockResolvedValueOnce(undefined);
  const replacement = replaceWindowDocument("origin", ["target"], true);
  const closing = stageDocumentWindowClose(true);
  await vi.waitFor(() => expect(vi.mocked(invoke).mock.calls).toHaveLength(1));
  complete({ deletedIds: ["origin"], warnings: ["资源清理待重试"] });
  expect(await replacement).toEqual({ deletedIds: ["origin"], warnings: ["资源清理待重试"] });
  await closing;
  expect(vi.mocked(invoke).mock.calls[1]).toEqual(["stage_document_window_close", { discard: true }]);
});
