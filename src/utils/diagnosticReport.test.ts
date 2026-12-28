import { expect, it } from "vitest";
import type { DiagnosticReport, IncidentFacts } from "../services/diagnostics";
import { distributionText, formatDuration, incidentHeadline, localTime, reportDetails, reportSummary, utcOffset } from "./diagnosticReport";

const facts = (value: Partial<IncidentFacts>): IncidentFacts => ({ grade: "problem", slowRequests: 0, failures: 0, crashes: 0, markers: 0, windows: 1, notes: [], operations: [], ...value });

it("describes an incident in one line with its durations", () => {
  expect(formatDuration(4830)).toBe("4.8 秒");
  expect(formatDuration(350)).toBe("350 毫秒");
  expect(incidentHeadline(facts({ stallMs: 4800, windows: 3, slowRequests: 2, slowestMs: 2600 }))).toBe("界面停顿 4.8 秒 · 2 个请求超过 2 秒，最长 2.6 秒 · 3 个窗口");
  expect(incidentHeadline(facts({ failures: 1 }))).toBe("操作失败");
  expect(incidentHeadline(facts({ crashes: 1, failures: 2 }))).toBe("程序崩溃 1 次 · 操作失败 2 次");
  expect(incidentHeadline(facts({ grade: "marker", markers: 1 }))).toBe("你记下的时刻");
  expect(incidentHeadline(facts({ stallMs: 1200, markers: 1 }))).toBe("界面停顿 1.2 秒 · 已记下");
  expect(incidentHeadline(facts({ grade: "light", slowRequests: 3, slowestMs: 700 }))).toBe("3 个请求较慢，最长 700 毫秒");
});

it("summarises lighter records as a distribution", () => {
  const distribution = { fromMs: 0, stallBoundsMs: [], requestBoundsMs: [], stalls: [37, 2, 0, 0], requests: [500, 0, 4, 1, 0] };
  expect(distributionText(distribution)).toBe("过去一天：0.25～1 秒的停顿 37 次，1～3 秒的停顿 2 次，0.5～2 秒的请求 4 次，2～5 秒的请求 1 次。");
  expect(distributionText({ ...distribution, stalls: [0, 0, 0, 0], requests: [9, 0, 0, 0, 0] })).toBe("过去一天没有统计到停顿或 0.1 秒以上的请求。");
});

const at = new Date(2026, 10, 30, 14, 3, 21).getTime();
const report: DiagnosticReport = {
  format: "thoughtrail-diagnostic-report", schema: 1, generatedAtMs: at + 60_000,
  environment: { appVersion: "0.1.9", commit: "137d6a6e2f", build: "release", os: "Windows 11 24H2 (26100.4061)", webView2: "131.0.2903.70", cpuCores: 8, memory: "16-32GB", displays: 2, displayScales: [1.5, 1], openWindows: 3, libraryDocuments: "1000-5000" },
  selection: { mode: "incidents", incidents: 2, omittedIncidents: 0 },
  incidents: [
    { ...facts({ stallMs: 4800, windows: 3, operations: ["list_documents", "save_document_checked"] }), number: 1, firstMs: at, lastMs: at + 4800, durationMs: 4800, appVersion: "0.1.9", build: "release", contextMs: 30000, events: [], records: [], omittedRecords: 0 },
    { ...facts({ grade: "marker", markers: 2, windows: 2, notes: ["切换到大库时 | 卡住了", "另一扇窗口也停住了"] }), number: 2, firstMs: at + 30_000, lastMs: at + 30_000, durationMs: 0, appVersion: "0.1.9", build: "release", contextMs: 120000, events: [], records: [], omittedRecords: 0 }
  ]
};

it("writes an issue summary with the environment, a table and the reporter's own words", () => {
  const text = reportSummary(report, "ThoughtRail-诊断-2026-11-30.json");
  expect(text).toContain("- 版本：0.1.9 · 137d6a6e2f · 正式版");
  expect(text).toContain("- 系统：Windows 11 24H2 (26100.4061) · WebView2 131.0.2903.70 · 8 核 · 内存 16-32GB");
  expect(text).toContain("- 使用环境：显示器 2 台（缩放 150%、100%） · 导出时打开 3 个窗口 · 库规模 1000-5000 篇");
  expect(text).toContain(`- 时间：本地时刻（${utcOffset(at)}）`);
  expect(text).toContain("| 1 | 2026-11-30 14:03:21（持续 4.8 秒） | 界面停顿 4.8 秒 · 3 个窗口 | `list_documents` `save_document_checked` |");
  expect(text).toContain("| 2 | 2026-11-30 14:03:51 | 你记下的时刻 · 2 个窗口 | — |");
  expect(text).toContain("> 2 号的描述：切换到大库时 | 卡住了\n> 2 号的描述：另一扇窗口也停住了");
  expect(text.indexOf("切换到大库时")).toBeLessThan(text.indexOf("另一扇窗口"));
  expect(text).toContain("`ThoughtRail-诊断-2026-11-30.json`");
});

it("adds local times to the attached file without changing the report", () => {
  const details = JSON.parse(reportDetails(report));
  expect(details.format).toBe("thoughtrail-diagnostic-report");
  expect(details.timezone).toBe(utcOffset(at));
  expect(details.incidents[0].firstAt).toBe(localTime(at));
  expect(details.incidents[0].firstMs).toBe(at);
  expect(details.environment).toEqual(report.environment);
});
