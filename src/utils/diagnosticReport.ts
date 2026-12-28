import type { DiagnosticDistribution, DiagnosticReport, IncidentFacts } from "../services/diagnostics";

/** "4.8 秒" from one second on, otherwise milliseconds. */
export function formatDuration(ms: number): string {
  if (ms >= 1000) return `${(Math.round(ms / 100) / 10).toString()} 秒`;
  return `${Math.round(ms)} 毫秒`;
}

/** Local wall-clock time, the form a reporter reads off their own screen. */
export function localTime(ms: number): string {
  const date = new Date(ms);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/** For example "UTC+08:00". */
export function utcOffset(ms = Date.now()): string {
  const minutes = -new Date(ms).getTimezoneOffset();
  const sign = minutes < 0 ? "-" : "+";
  const absolute = Math.abs(minutes);
  return `UTC${sign}${String(Math.floor(absolute / 60)).padStart(2, "0")}:${String(absolute % 60).padStart(2, "0")}`;
}

/** One line per incident: "界面停顿 4.8 秒 · 3 个窗口 · 期间 2 个请求超过 2 秒". */
export function incidentHeadline(facts: IncidentFacts): string {
  const parts: string[] = [];
  if (facts.grade === "marker" && !facts.crashes && !facts.failures && !facts.stallMs && !facts.slowestMs) parts.push("你记下的时刻");
  if (facts.crashes) parts.push(`程序崩溃 ${facts.crashes} 次`);
  if (facts.failures) parts.push(facts.failures > 1 ? `操作失败 ${facts.failures} 次` : "操作失败");
  if (facts.stallMs) parts.push(`界面停顿 ${formatDuration(facts.stallMs)}`);
  if (facts.slowestMs) {
    parts.push(facts.slowRequests > 1
      ? `${facts.slowRequests} 个请求${facts.grade === "light" ? "较慢" : "超过 2 秒"}，最长 ${formatDuration(facts.slowestMs)}`
      : `请求 ${formatDuration(facts.slowestMs)}`);
  }
  if (facts.windows > 1) parts.push(`${facts.windows} 个窗口`);
  if (facts.markers && parts[0] !== "你记下的时刻") parts.push("已记下");
  return parts.join(" · ") || "记录";
}

const stallLabels = ["0.25～1 秒", "1～3 秒", "3～10 秒", "10 秒以上"];
const requestLabels = ["0.1 秒以内", "0.1～0.5 秒", "0.5～2 秒", "2～5 秒", "5 秒以上"];
/** "过去一天：0.25～1 秒的停顿 37 次 …"; quick requests are left out as they say nothing. */
export function distributionText(distribution: DiagnosticDistribution | undefined): string {
  if (!distribution) return "";
  const stalls = distribution.stalls.map((count, i) => count ? `${stallLabels[i]}的停顿 ${count} 次` : "").filter(Boolean);
  const requests = distribution.requests.slice(1).map((count, i) => count ? `${requestLabels[i + 1]}的请求 ${count} 次` : "").filter(Boolean);
  if (!stalls.length && !requests.length) return "过去一天没有统计到停顿或 0.1 秒以上的请求。";
  return `过去一天：${[...stalls, ...requests].join("，")}。`;
}

function environmentLines(environment: Record<string, unknown>): string[] {
  const text = (value: unknown) => typeof value === "string" || typeof value === "number" ? String(value) : null;
  const build = environment.build === "release" ? "正式版" : environment.build === "development" ? "开发版" : text(environment.build);
  const version = [text(environment.appVersion), text(environment.commit), build].filter(Boolean);
  const system = [text(environment.os), environment.webView2 ? `WebView2 ${text(environment.webView2)}` : null,
    environment.cpuCores ? `${text(environment.cpuCores)} 核` : null, environment.memory ? `内存 ${text(environment.memory)}` : null].filter(Boolean);
  const scales = Array.isArray(environment.displayScales) ? environment.displayScales.map(scale => `${Math.round(Number(scale) * 100)}%`).join("、") : "";
  const usage = [environment.displays ? `显示器 ${text(environment.displays)} 台${scales ? `（缩放 ${scales}）` : ""}` : null,
    environment.openWindows ? `导出时打开 ${text(environment.openWindows)} 个窗口` : null,
    environment.libraryDocuments ? `库规模 ${text(environment.libraryDocuments)} 篇` : null].filter(Boolean);
  return [
    `- 版本：${version.join(" · ") || "未知"}`,
    system.length ? `- 系统：${system.join(" · ")}` : "",
    usage.length ? `- 使用环境：${usage.join(" · ")}` : ""
  ].filter(Boolean);
}

/** The text pasted into an issue body: what happened, when, and on what. The file carries the records. */
export function reportSummary(report: DiagnosticReport, fileName: string): string {
  const offset = utcOffset(report.generatedAtMs);
  const lines = [
    "### ThoughtRail 诊断摘要",
    "",
    ...environmentLines(report.environment),
    `- 时间：本地时刻（${offset}）`,
    `- 导出：${report.selection.mode === "range" ? "按时间段" : "所选问题"}，共 ${report.incidents.length} 次${report.selection.omittedIncidents ? `，另有 ${report.selection.omittedIncidents} 次较早的未收入` : ""}`,
    "",
    "| # | 时间 | 问题 | 涉及操作 |",
    "|---|---|---|---|"
  ];
  for (const incident of report.incidents) {
    const span = incident.durationMs >= 1000 ? `（持续 ${formatDuration(incident.durationMs)}）` : "";
    const operations = incident.operations.map(operation => `\`${operation}\``).join(" ");
    lines.push(`| ${incident.number} | ${localTime(incident.firstMs)}${span} | ${incidentHeadline(incident).replace(/\|/g, "\\|")} | ${operations || "—"} |`);
  }
  const notes = report.incidents.flatMap(incident => incident.notes.map(note => `> ${incident.number} 号的描述：${note}`));
  if (notes.length) lines.push("", ...notes);
  lines.push("", `详细记录见附件 \`${fileName}\`（库、窗口、文档已换成只在本文件内有效的编号）。`);
  return lines.join("\n");
}

/** The attached file: the report as prepared, plus local times so it reads without conversion. */
export function reportDetails(report: DiagnosticReport): string {
  return JSON.stringify({
    ...report,
    generatedAt: localTime(report.generatedAtMs),
    timezone: utcOffset(report.generatedAtMs),
    incidents: report.incidents.map(incident => ({ ...incident, firstAt: localTime(incident.firstMs), lastAt: localTime(incident.lastMs) }))
  }, null, 2);
}

export function reportFileName(date: string): string {
  return `ThoughtRail-诊断-${date}.json`;
}
