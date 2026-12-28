import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import path from "node:path";

export async function desktopPlaywright() {
  const require = createRequire(import.meta.url);
  if (process.env.THOUGHTRAIL_PLAYWRIGHT_MODULE) return require(process.env.THOUGHTRAIL_PLAYWRIGHT_MODULE);
  try { return require("playwright"); } catch (error) { if (error.code !== "MODULE_NOT_FOUND") throw error; }
  const cache = path.join(process.env.npm_config_cache || path.join(process.env.LOCALAPPDATA, "npm-cache"), "_npx");
  for (const dir of (await readdir(cache).catch(() => [])).sort()) {
    const candidate = path.join(cache, dir, "node_modules", "playwright");
    if (existsSync(path.join(candidate, "package.json"))) return require(candidate);
  }
  throw new Error("未找到项目原生验收使用的 Playwright，可通过 THOUGHTRAIL_PLAYWRIGHT_MODULE 指定");
}
