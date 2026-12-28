// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { DiagnosticsDialog } from "./DiagnosticsDialog";
import { localTime } from "../utils/diagnosticReport";
import {
  annotateDiagnosticMoment, markDiagnosticMoment, prepareDiagnosticReport, readDiagnosticEvent, readDiagnostics, saveDiagnosticReport,
  setDiagnosticDetailMode, type DiagnosticIncident, type DiagnosticIndex
} from "../services/diagnostics";
vi.mock("../services/diagnostics", () => ({
  readDiagnostics: vi.fn(), readDiagnosticEvent: vi.fn(), openDiagnosticsDirectory: vi.fn(), prepareDiagnosticReport: vi.fn(),
  saveDiagnosticReport: vi.fn(), setDiagnosticDetailMode: vi.fn(), markDiagnosticMoment: vi.fn(), annotateDiagnosticMoment: vi.fn(),
  localDate: () => "2026-11-30"
}));
let root: Root;
afterEach(async () => { if (root) await act(async () => root.unmount()); document.body.replaceChildren(); vi.clearAllMocks(); vi.unstubAllGlobals(); });
function button(text: string) { return [...document.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent === text && !b.closest("[hidden]"))!; }
async function click(text: string) { await act(async () => button(text).click()); }
async function key(target: Element, value: string) { await act(async () => target.dispatchEvent(new KeyboardEvent("keydown", { key: value, bubbles: true }))); }
const base = 1_790_000_000_000;
const incident = (i: number, extra: Partial<DiagnosticIncident> = {}): DiagnosticIncident => ({
  id: `event-${i * 2}`, sessionId: "session", appVersion: "0.1.9", build: "development", firstMs: base - i * 60_000, lastMs: base - i * 60_000 + 4800,
  eventIds: [`event-${i * 2}`, `event-${i * 2 + 1}`], libraries: 1, grade: "problem", stallMs: 4800, slowRequests: 2, slowestMs: 2600,
  failures: 0, crashes: 0, markers: 0, windows: 3, notes: [], operations: ["list_documents"], ...extra
});
function index(extra: Partial<DiagnosticIndex> = {}): DiagnosticIndex {
  return {
    currentSession: { appVersion: "0.1.9", sessionId: "current", build: "development", appIdentifier: "test" }, directory: "test", updatedAtMs: 1, health: {}, measurement: {},
    events: Array.from({ length: 400 }, (_, i) => ({ id: `event-${i}`, operation: `operation-${i}`, sessionId: "session", appVersion: "0.1.9", build: "development", kind: "responsiveness", firstMs: 1, lastMs: 2, count: 1, libraryKey: "library", windowKey: "window", omittedSamples: 0 })),
    incidents: Array.from({ length: 200 }, (_, i) => incident(i)),
    lightIncidents: [incident(500, { id: "light", eventIds: [], grade: "light", stallMs: null, slowestMs: 700, slowRequests: 3, windows: 1 })],
    distribution: { fromMs: 0, stallBoundsMs: [], requestBoundsMs: [], stalls: [37, 0, 0, 0], requests: [0, 0, 0, 0, 0] },
    detailedUntilMs: null, ...extra
  };
}
async function mount(value = index()) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(readDiagnostics).mockResolvedValue(value);
  const host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  const close = vi.fn(); await act(async () => root.render(<DiagnosticsDialog onClose={close} />)); return close;
}

it("lists problems with their durations and the lighter ones as a distribution", async () => {
  await mount();
  const rows = document.querySelectorAll(".diagnostics-scroll tbody tr");
  expect(rows).toHaveLength(200);
  expect(rows[0].textContent).toContain("界面停顿 4.8 秒 · 2 个请求超过 2 秒，最长 2.6 秒 · 3 个窗口");
  expect(rows[0].textContent).toContain("持续 4.8 秒");
  expect(document.querySelector(".diagnostics-distribution")?.textContent).toBe("过去一天：0.25～1 秒的停顿 37 次。");
  const toggle = [...document.querySelectorAll("label")].find(label => label.textContent?.includes("同时列出较轻的记录（1）"))!.querySelector("input")!;
  await act(async () => toggle.click());
  expect(document.querySelectorAll(".diagnostics-scroll tbody tr")).toHaveLength(201);
  expect(document.querySelector(".diagnostics-scroll")?.textContent).toContain("3 个请求较慢，最长 700 毫秒");
});

it("makes an incident's technical details the visible panel and keeps the list position", async () => {
  let finish!: (v: unknown) => void;
  vi.mocked(readDiagnosticEvent).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })).mockResolvedValueOnce({ requestId: "second" });
  const close = await mount();
  const list = document.querySelector<HTMLElement>(".diagnostics-scroll")!; list.scrollTop = 1000;
  await click("详情");
  expect(list.hidden).toBe(true);
  expect(document.activeElement?.id).toBe("diagnostics-detail-title");
  expect(document.activeElement?.textContent).toContain("第 1/2 条");
  expect(document.querySelector(".diagnostics-detail")?.textContent).toContain("正在读取事件详情");
  await click("下一事件");
  expect(button("下一事件").disabled).toBe(true);
  expect(document.querySelector(".diagnostics-detail__content")?.textContent).toContain("second");
  await act(async () => finish({ requestId: "stale-first" }));
  expect(document.querySelector(".diagnostics-detail__content")?.textContent).not.toContain("stale-first");
  await key(document.querySelector(".diagnostics-dialog")!, "Escape");
  expect(list.hidden).toBe(false); expect(list.scrollTop).toBe(1000); expect(close).not.toHaveBeenCalled();
});

it("shows an expired or unreadable event and can retry without closing the dialog", async () => {
  await mount();
  vi.mocked(readDiagnosticEvent).mockRejectedValueOnce(new Error("事件已淘汰")).mockResolvedValueOnce({ requestId: "recovered" });
  await click("详情");
  expect(document.querySelector("[role=alert]")?.textContent).toContain("事件已淘汰");
  await click("重新读取");
  expect(document.querySelector(".diagnostics-detail__content")?.textContent).toContain("recovered");
  expect(document.querySelector("[role=alert]")).toBeNull();
});

it("previews the chosen problems before copying the summary or saving the file", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  // WebView2 drops focus from the export button while it is disabled for the preparation.
  vi.mocked(prepareDiagnosticReport).mockImplementation(async () => { (document.activeElement as HTMLElement | null)?.blur(); return {
    format: "thoughtrail-diagnostic-report", schema: 1, generatedAtMs: base, environment: { appVersion: "0.1.9", build: "development" },
    selection: { mode: "incidents", incidents: 1, omittedIncidents: 0 },
    incidents: [{ ...incident(1), number: 1, durationMs: 4800, contextMs: 30000, events: [], records: [{ library: "library-1" }], omittedRecords: 0 }]
  }; });
  vi.mocked(saveDiagnosticReport).mockResolvedValue("D:/reports/ThoughtRail-诊断-2026-11-30.json");
  const close = await mount();
  expect(button("导出所选（0）").disabled).toBe(true);
  const boxes = document.querySelectorAll<HTMLInputElement>(".diagnostics-scroll tbody input[type=checkbox]");
  await act(async () => boxes[1].click());
  button("导出所选（1）").focus();
  await click("导出所选（1）");
  expect(prepareDiagnosticReport).toHaveBeenCalledWith({ incidentIds: ["event-2"] });
  expect(document.querySelector<HTMLElement>(".diagnostics-scroll")!.hidden).toBe(true);
  expect(document.activeElement?.id).toBe("diagnostics-preview-title");
  const summary = document.querySelector(".diagnostics-preview__summary")!.textContent!;
  expect(summary).toContain("### ThoughtRail 诊断摘要");
  expect(summary).toContain("`ThoughtRail-诊断-2026-11-30.json`");
  await click("复制摘要");
  expect(writeText).toHaveBeenCalledWith(summary);
  expect(document.querySelector("[role=status]")?.textContent).toContain("已复制摘要");
  await click("保存详情文件");
  const saved = JSON.parse(vi.mocked(saveDiagnosticReport).mock.calls[0][0]);
  expect(saved.incidents[0].records).toEqual([{ library: "library-1" }]);
  expect(saved.incidents[0].firstAt).toBeTruthy();
  expect(document.querySelector("[role=status]")?.textContent).toContain("已保存详情文件");
  // The folded file content is skipped by the browser, so Tab wraps from its summary.
  const fold = document.querySelector<HTMLElement>(".diagnostics-preview details > summary")!;
  fold.focus();
  await key(fold, "Tab");
  expect(document.activeElement?.getAttribute("aria-label")).toBe("关闭诊断记录");
  await key(document.querySelector(".diagnostics-dialog")!, "Escape");
  expect(document.querySelector<HTMLElement>(".diagnostics-scroll")!.hidden).toBe(false);
  expect(document.activeElement).toBe(button("导出所选（1）"));
  expect(close).not.toHaveBeenCalled();
  await key(document.activeElement!, "Escape");
  expect(close).toHaveBeenCalledTimes(1);
});

it("exports a time range with the lighter records only when they are listed", async () => {
  vi.mocked(prepareDiagnosticReport).mockRejectedValue("这段时间没有记录到问题");
  await mount();
  const [from, to] = document.querySelectorAll<HTMLInputElement>('input[type="datetime-local"]');
  const set = async (input: HTMLInputElement, value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await set(from, "2026-11-30T10:00"); await set(to, "2026-11-30T09:00");
  expect(button("导出这段时间").disabled).toBe(true);
  await set(to, "2026-11-30T11:00");
  await click("导出这段时间");
  expect(prepareDiagnosticReport).toHaveBeenLastCalledWith({ fromMs: new Date("2026-11-30T10:00").getTime(), toMs: new Date("2026-11-30T11:00").getTime(), includeLight: false });
  expect(document.querySelector("[role=alert]")?.textContent).toBe("这段时间没有记录到问题");
  expect(document.querySelector<HTMLElement>(".diagnostics-scroll")!.hidden).toBe(false);
});

it("turns detailed recording on with its end time and off again", async () => {
  vi.mocked(setDiagnosticDetailMode).mockResolvedValueOnce(base + 86_400_000).mockResolvedValueOnce(null);
  await mount();
  const toggle = () => [...document.querySelectorAll("label")].find(label => label.textContent?.includes("详细记录模式"))!.querySelector("input")!;
  await act(async () => toggle().click());
  expect(setDiagnosticDetailMode).toHaveBeenLastCalledWith(true);
  expect(toggle().checked).toBe(true);
  expect(document.querySelector(".diagnostics-actions")?.textContent).toContain(`${localTime(base + 86_400_000)} 自动关闭`);
  await act(async () => toggle().click());
  expect(setDiagnosticDetailMode).toHaveBeenLastCalledWith(false);
  expect(toggle().checked).toBe(false);
});

it("records the moment first, then the optional sentence, without closing the list", async () => {
  vi.mocked(markDiagnosticMoment).mockResolvedValue("marker-1");
  vi.mocked(annotateDiagnosticMoment).mockResolvedValue(undefined);
  const close = await mount();
  await click("记下刚才的问题…");
  const dialog = document.querySelector(".diagnostic-mark-dialog")!;
  expect(markDiagnosticMoment).toHaveBeenCalledTimes(1);
  expect(dialog.querySelector("[role=status]")?.textContent).toContain("前后 2 分钟的记录会一并保存");
  expect(readDiagnostics).toHaveBeenCalledTimes(2);
  const input = dialog.querySelector("input")!;
  expect(document.activeElement).toBe(input);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "切换到大库时卡住了");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click("保存说明");
  expect(annotateDiagnosticMoment).toHaveBeenCalledWith("marker-1", "切换到大库时卡住了");
  expect(document.querySelector(".diagnostic-mark-dialog")).toBeNull();
  await click("记下刚才的问题…");
  await key(document.querySelector(".diagnostic-mark-dialog input")!, "Escape");
  expect(document.querySelector(".diagnostic-mark-dialog")).toBeNull();
  expect(document.querySelector(".diagnostics-dialog")).not.toBeNull();
  expect(close).not.toHaveBeenCalled();
});
