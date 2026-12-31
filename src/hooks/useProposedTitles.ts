import { visibleBody } from "../services/passages";
import { useCallback, useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { generateAiTitle } from "../services/ai";
import { getVaultDocument } from "../services/vault";
import { broadcastVaultChange } from "../services/windowing";
import type { OllamaSettings, OllamaModel, ThoughtDocument } from "../types";
import { aiPromptSnapshot } from "../utils/aiPrompts";

import { canProposeTitle } from "../utils/proposedTitleEligibility";
import { libraryTitleRunActive } from "../utils/libraryTitleRunLock";

/** Serializes local title proposals across windows. */
export const PROPOSED_TITLE_LOCK = "thoughtrail.local-proposed-titles";

interface ProposalOptions {
  libraryId?: string; documents: ThoughtDocument[]; settings: OllamaSettings; models: OllamaModel[];
  automaticSample?: string;
  auto: boolean; busy: boolean; refresh: () => Promise<unknown>;
}

export function localTitleEndpoint(settings: OllamaSettings) {
  const url = new URL(settings.baseUrl);
  if (!["localhost","127.0.0.1","[::1]"].includes(url.hostname) || url.protocol !== "http:") throw new Error("拟定标题需要本机 Ollama 地址");
  return url.toString();
}

/** The configured local title model, or the first local text model. */
export function localTitleModel(settings: OllamaSettings, models: OllamaModel[]) {
  const configured = settings.titleProvider === "ollama" ? settings.titleModel : "";
  return configured || models.find(item => item.capabilities.includes("completion"))?.name ||
    models.find(item => !item.name.toLowerCase().includes("embed") && !item.capabilities.includes("embedding"))?.name;
}

export async function localTitle(settings: OllamaSettings, models: OllamaModel[], library: string, doc: ThoughtDocument,
  request: { taskId?: string; model?: string } = {}) {
  const url = localTitleEndpoint(settings);
  const model = request.model || localTitleModel(settings, models);
  if (!model) throw new Error("请先在设置中选择或连接本机文字模型");
  const candidate = await generateAiTitle(request.taskId ?? crypto.randomUUID(), { libraryId: library, documentId: doc.id }, "ollama", url, model, visibleBody(doc),
    settings.titleControls, aiPromptSnapshot("title", settings.taskInstructions.title), undefined, library);
  return candidate.title;
}

export function useProposedTitles(options: ProposalOptions) {
  const latest = useRef(options);
  latest.current = options;
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const generate = useCallback(async (ids: string[], automatic = false, sampleResult?: () => Promise<string>) => {
    const library = latest.current.libraryId;
    if (!library || !ids.length) return 0;
    const run = async () => {
      let count = 0;
      for (const id of ids) {
        const state = latest.current;
        if (!alive.current || state.libraryId !== library || state.busy || (automatic && !state.auto)) break;
        // Idle titling yields to a library-wide run in any window.
        if (automatic && await libraryTitleRunActive()) break;
        const doc = await getVaultDocument(id);
        const current = latest.current.documents.find(item => item.id === id);
        if (!canProposeTitle(doc) || !current || current.body !== doc.body) continue;
        const title = import.meta.env.MODE === "manual-acceptance" && sampleResult
          ? await sampleResult() : await localTitle(state.settings, state.models, library, doc);
        if (!alive.current || latest.current.libraryId !== library) break;
        const pending = latest.current.documents.find(item => item.id === id);
        if (!pending || !canProposeTitle(pending) || pending.body !== doc.body) continue;
        const saved = await invoke<boolean>("store_proposed_title", { documentId:id, body:doc.body,title,libraryId:library });
        if (saved) { count++; await broadcastVaultChange(id, "title"); await state.refresh(); }
      }
      return count;
    };
    return navigator.locks ? navigator.locks.request(PROPOSED_TITLE_LOCK, { ifAvailable: automatic }, lock => lock ? run() : 0) : run();
  }, []);

  useEffect(() => {
    if (!options.auto || !options.libraryId) return;
    let checking = false, retryAfter = 0;
    const timer = window.setInterval(async () => {
      if (checking || Date.now() < retryAfter || latest.current.busy) return;
      const sample = import.meta.env.MODE === "manual-acceptance" ? latest.current.automaticSample : undefined;
      const doc = latest.current.documents.find(item => (!sample || item.id === sample) && canProposeTitle(item));
      if (!doc) return;
      checking = true;
      try {
        if (await libraryTitleRunActive()) return;
        if (await invoke<number>("system_idle_seconds") >= 60) {
          const result = import.meta.env.MODE === "manual-acceptance" && sample ? async () => "空闲拟题测试结果" : undefined;
          await generate([doc.id], true, result);
        }
      } catch { retryAfter = Date.now() + 300000; }
      finally { checking = false; }
    }, 30000);
    return () => window.clearInterval(timer);
  }, [options.auto, options.libraryId, generate]);
  return generate;
}
