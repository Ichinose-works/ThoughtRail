// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ScheduledBackupResult } from "../types";
import { useVaultBackups } from "./useVaultBackups";

const api = vi.hoisted(() => ({ runScheduledBackup: vi.fn(), listBackups: vi.fn() }));
vi.mock("../services/vault", () => ({
  ...api, createManualBackup: vi.fn(), openBackupDirectory: vi.fn(), runRestoreDrill: vi.fn()
}));
vi.mock("../services/settingsSync", () => ({
  observeSettingChange: () => () => {}, signalSettingChange: vi.fn()
}));
const success: ScheduledBackupResult = { created: [], prunedCount: 0, warning: null };
let root: Root;
let host: HTMLElement;
function Probe({ library }: { library: string }) {
  const state = useVaultBackups({ enabled: true, libraryId: library });
  return <div>{state.warning ?? state.backups.map(record => record.id).join(",")}</div>;
}
const wake = () => {
  document.dispatchEvent(new Event("visibilitychange"));
  window.dispatchEvent(new Event("focus"));
};
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-18T15:00:00Z"));
  vi.resetAllMocks();
  api.runScheduledBackup.mockResolvedValue(success);
  api.listBackups.mockResolvedValue([]);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("checks at startup, on a new day after wake, and on rollover in a window left open", async () => {
  await act(async () => root.render(<Probe library="A" />));
  await act(async () => wake());
  expect(api.runScheduledBackup).toHaveBeenCalledTimes(1);
  vi.setSystemTime(new Date("2026-11-19T23:59:30Z"));
  await act(async () => wake());
  expect(api.runScheduledBackup).toHaveBeenCalledTimes(2);
  await act(async () => vi.advanceTimersByTimeAsync(60_000));
  expect(api.runScheduledBackup).toHaveBeenCalledTimes(3);
  expect(api.listBackups).toHaveBeenCalledTimes(3);
});

it("waits five minutes after a warning and retries without needing to restart", async () => {
  api.runScheduledBackup.mockResolvedValueOnce({ ...success, warning: "磁盘暂时不可用" });
  await act(async () => root.render(<Probe library="A" />));
  expect(host.textContent).toBe("磁盘暂时不可用");
  await act(async () => vi.advanceTimersByTimeAsync(299_999));
  await act(async () => wake());
  expect(api.runScheduledBackup).toHaveBeenCalledTimes(1);
  await act(async () => vi.advanceTimersByTimeAsync(1));
  expect(api.runScheduledBackup).toHaveBeenCalledTimes(2);
  expect(host.textContent).toBe("");
});

it("discards a pending backup response from the previously selected library", async () => {
  let finish!: (result: ScheduledBackupResult) => void;
  api.runScheduledBackup.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await act(async () => root.render(<Probe library="A" />));
  api.listBackups.mockResolvedValue([{ id: "B-backup" }]);
  await act(async () => root.render(<Probe library="B" />));
  expect(host.textContent).toBe("B-backup");
  await act(async () => finish({ ...success, warning: "A-error" }));
  expect(host.textContent).toBe("B-backup");
  expect(api.listBackups).toHaveBeenCalledTimes(1);
});

it("discards an old backup detail that returns after a privacy deposit", async () => {
  let finish!: (value: { id: string }[]) => void;
  api.listBackups.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await act(async () => root.render(<Probe library="A" />));
  api.listBackups.mockResolvedValue([{ id: "当前清单" }]);
  await act(async () => window.dispatchEvent(new CustomEvent("thoughtrail:privacy-changed", {
    detail: { libraryId: "A", documentId: "doc", hidden: true }
  })));
  expect(host.textContent).toBe("当前清单");
  await act(async () => finish([{ id: "旧附件路径" }]));
  expect(host.textContent).toBe("当前清单");
});
