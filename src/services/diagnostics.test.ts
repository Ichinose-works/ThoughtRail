import { beforeEach, describe, expect, it, vi } from "vitest";
const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
import { measuredInvoke, carryDiagnosticReceipt, recordDocumentSync } from "./diagnostics";

describe("diagnostic IPC observation", () => {
  beforeEach(() => { vi.restoreAllMocks(); invoke.mockReset(); });
  it("returns the authoritative receipt without awaiting failed diagnostic reporting", async () => {
    vi.spyOn(performance, "now").mockReturnValueOnce(0).mockReturnValueOnce(240);
    const receipt = { id: "doc", updatedAt: 1 };
    invoke.mockResolvedValueOnce(receipt).mockRejectedValueOnce(new Error("logger unavailable"));
    expect(await measuredInvoke("save_document_checked", { input: { body: "private text" } })).toBe(receipt);
    expect(invoke).toHaveBeenNthCalledWith(2, "record_frontend_timing", { input: { operation: "save_document_checked", elapsedMs: 240, failed: false, updatedAt: 1, trace: invoke.mock.calls[0][1].diagnostic } });
    expect(JSON.stringify(invoke.mock.calls[1])).not.toContain("private");
  });
  it("preserves save errors and never forwards their messages into diagnostics", async () => {
    invoke.mockRejectedValueOnce(new Error("BODY_CONFLICT:private")).mockResolvedValueOnce(undefined);
    await expect(measuredInvoke("save_document_checked", { input: {} })).rejects.toThrow("BODY_CONFLICT:private");
    expect(invoke.mock.calls[1][1].input.failed).toBe(true);
    expect(JSON.stringify(invoke.mock.calls[1])).not.toContain("private");
  });
});

it("carries the same request id without forwarding the payload to diagnostics", async () => {
  invoke.mockResolvedValueOnce({ok:true});
  await measuredInvoke("list_folders", {secret: "not-a-log-field"});
  expect(invoke.mock.calls[0][1].diagnostic.requestId).toMatch(/^[a-f0-9-]{36}$/);
  expect(invoke.mock.calls[0][1].diagnostic.sentAtMs).toBeTypeOf("number");
});

it("associates fast save/read receipts and sync decisions without logging body hashes", async () => {
  invoke.mockReset(); vi.spyOn(performance, "now").mockReturnValue(10);
  const id = "00000000-0000-4000-8000-000000000123";
  const receipt = { id, updatedAt: 321, body: "private", contentHash: "sensitive-hash" };
  invoke.mockResolvedValueOnce(receipt).mockResolvedValue(undefined);
  const result = await measuredInvoke<object>("get_active_document", { input: { id } });
  const mapped = carryDiagnosticReceipt(result, { updatedAt: 321 });
  recordDocumentSync(mapped, "sync_preserved_dirty");
  const timings = invoke.mock.calls.filter(([op]) => op === "record_frontend_timing");
  expect(timings).toHaveLength(2);
  expect(timings[0][1].input.trace.documentId).toBe(id);
  expect(timings[1][1].input.trace.requestId).toBe(timings[0][1].input.trace.requestId);
  expect(timings[1][1].input.observation).toBe("sync_preserved_dirty");
  expect(timings[0][1].input.updatedAt).toBe(321);
  expect(JSON.stringify(timings)).not.toMatch(/private|sensitive-hash|contentHash/);
});
