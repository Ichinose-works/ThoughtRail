import { appendFileSync, readFileSync, existsSync, writeFileSync } from "node:fs";
const root = "src-tauri/target/";
const markers = root + "m12-native-profile-phases.jsonl";
if (process.argv[2] === "mark") {
  const marker = { phase: process.argv[3], ts: Date.now() };
  appendFileSync(markers, JSON.stringify(marker) + "\n");
  console.log(marker);
} else {
  const read = path => existsSync(path) ? readFileSync(path, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse) : [];
  const phases = read(markers), rows = read(root + "m12-native-profile.jsonl");
  const summarize = values => {
    const sorted = values.sort((a, b) => a - b);
    return { count: sorted.length, p50: sorted.length ? +sorted[Math.floor((sorted.length - 1) * .5)].toFixed(2) : 0,
      p95: sorted.length ? +sorted[Math.floor((sorted.length - 1) * .95)].toFixed(2) : 0,
      max: sorted.length ? +sorted.at(-1).toFixed(2) : 0 };
  };
  const report = phases.flatMap((phase, index) => {
    if (phase.phase === "idle") return [];
    const selected = rows.filter(row => row.ts >= phase.ts && row.ts < (phases[index + 1]?.ts ?? Date.now()));
    const groups = new Map();
    for (const row of selected) {
      const key = row.event + (row.detail ? ":" + row.detail : "");
      const values = groups.get(key) ?? []; values.push(row.ms); groups.set(key, values);
    }
    return [{ phase: phase.phase, windows: [...new Set(selected.map(row => row.window))],
      metrics: Object.fromEntries([...groups].map(([key, values]) => [key, summarize(values)])) }];
  });
  writeFileSync(root + "m12-native-profile-report.json", JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
}
