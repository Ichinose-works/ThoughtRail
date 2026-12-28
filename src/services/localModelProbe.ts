import { listOllamaModels } from "./ai";
import type { OllamaModel } from "../types";

interface ProbeResult { checkedAt: number; models: OllamaModel[]; problem: string | null }
export const probeKey = (url: string) => "thoughtrail.ollama.health." + url.trim().replace(/\/+$/, "");

export function readProbe(key: string): ProbeResult | null {
  try {
    const value = JSON.parse(window.localStorage.getItem(key) ?? "null");
    return value && Number.isFinite(value.checkedAt) && Array.isArray(value.models) &&
      value.models.every((model: OllamaModel) => typeof model?.name === "string" && Array.isArray(model.capabilities)) &&
      (value.problem === null || typeof value.problem === "string") ? value : null;
  } catch { return null; }
}

export async function probeModels(url: string, automatic: boolean): Promise<ProbeResult> {
  const key = probeKey(url);
  const started = Date.now();
  const probe = async () => {
    const cached = readProbe(key);
    if (automatic && cached && cached.checkedAt >= started - 1500) return cached;
    let models: OllamaModel[] = [], problem = null;
    try {
      models = await listOllamaModels(url);
      if (!models.length) problem = "Ollama 已连接，但尚未安装可用模型。";
    } catch (error) { problem = String(error); }
    const result = { checkedAt: Date.now(), models, problem };
    try { window.localStorage.setItem(key, JSON.stringify(result)); } catch { /* The calling window still receives the result. */ }
    return result;
  };
  return navigator.locks ? navigator.locks.request(key, probe) : probe();
}
