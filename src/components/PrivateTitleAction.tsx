import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { AI_PROVIDER_LABELS, loadSettings } from "../hooks/useLocalAi";
import { cancelAiTask, listCloudAiModels, listOllamaModels } from "../services/ai";
import type { AiProvider, AiProviderModel, TitleCandidate } from "../types";
import { curatedTextModels, supportsTextModelFilter } from "../utils/aiModelCatalog";

interface Props {
  token: string;
  documentId: string;
  libraryId: string;
  beforePreview?: () => Promise<boolean>;
  onTitle: (title: string) => void;
}

interface Preview {
  grantId: string;
  provider: string;
  model: string;
  endpoint: string;
  characters: number;
  truncated: boolean;
}

export function PrivateTitleAction({ token, documentId, libraryId, beforePreview, onTitle }: Props) {
  const [open, setOpen] = useState(false);
  const [provider, setProvider] = useState<AiProvider>("ollama");
  const [model, setModel] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [models, setModels] = useState<AiProviderModel[]>([]);
  const [showAllModels, setShowAllModels] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [candidate, setCandidate] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const generation = useRef(0);
  const sending = useRef<string | null>(null);

  useEffect(() => {
    setOpen(false);
    return () => {
      generation.current++;
      if (sending.current) void cancelAiTask(sending.current).catch(() => {});
      sending.current = null;
    };
  }, [documentId, libraryId, token]);

  function openForm() {
    const settings = loadSettings();
    setProvider(settings.titleProvider);
    setModel(settings.titleModel);
    setBaseUrl(settings.baseUrl);
    setPreview(null);
    setCandidate("");
    setModels([]);
    setShowAllModels(false);
    setError("");
    setBusy(false);
    setOpen(true);
  }

  async function run(action: (current: () => boolean) => Promise<void>) {
    const turn = ++generation.current;
    const current = () => turn === generation.current;
    setBusy(true);
    setError("");
    try { await action(current); }
    catch (caught) { if (current()) setError(String(caught)); }
    finally { if (current()) setBusy(false); }
  }

  function dismiss() {
    generation.current++;
    if (sending.current) void cancelAiTask(sending.current).catch(() => {});
    sending.current = null;
    setOpen(false);
  }

  if (!open) return <button type="button" onClick={openForm}>手动 AI 拟题</button>;
  return <section aria-label="私密文档单次拟题">
    {candidate ? <>
      <p>候选标题 <strong>{candidate}</strong></p>
      <button type="button" onClick={() => { onTitle(candidate); setOpen(false); }}>采用标题</button>
    </> : preview ? <>
      <p>发送到 <strong>{preview.provider} · {preview.model}</strong><br />{preview.endpoint}</p>
      <p>{preview.truncated
        ? `发送已保存正文的前 9,000 字与后 3,000 字（共 ${preview.characters.toLocaleString()} 字）。`
        : `发送已保存的全部正文（${preview.characters.toLocaleString()} 字）。`}</p>
      <button type="button" disabled={busy} onClick={() => void run(async current => {
        const grantId = preview.grantId;
        try {
          if (beforePreview && !(await beforePreview())) throw new Error("请先保存当前正文，再重新确认");
          if (!current()) return;
          sending.current = grantId;
          const candidate = await invoke<TitleCandidate>("confirm_private_title", { token, grantId });
          if (current()) setCandidate(candidate.title);
        } finally {
          if (sending.current === grantId) sending.current = null;
          if (current()) setPreview(null);
        }
      })}>{busy ? "正在拟题…" : "确认仅发送这一次"}</button>
      <button type="button" disabled={busy} onClick={() => setPreview(null)}>更改模型</button>
    </> : <>
      <label>提供商 <select disabled={busy} value={provider} onChange={event => {
        const next = event.target.value as AiProvider;
        const settings = loadSettings();
        setProvider(next);
        setModel(settings.titleProvider === next ? settings.titleModel : "");
        setModels([]);
        setShowAllModels(false);
        setError("");
      }}>{Object.entries(AI_PROVIDER_LABELS).map(([id,label]) =>
        <option value={id} key={id}>{label}</option>)}</select></label>
      <label>模型 <input disabled={busy} list="private-title-models" value={model}
        onChange={event => setModel(event.target.value)} /></label>
      <datalist id="private-title-models">{curatedTextModels(models, provider, showAllModels)
        .map(item => <option key={item.name} value={item.name} label={item.displayName ?? item.name} />)}</datalist>
      {models.length > 0 && supportsTextModelFilter(provider) && <button type="button" disabled={busy}
        aria-pressed={showAllModels} onClick={() => setShowAllModels(value => !value)}>{showAllModels ? "仅显示主流" : "显示全部"}</button>}
      <button type="button" disabled={busy} onClick={() => void run(async current => {
        const list = provider === "ollama" ? (await listOllamaModels(baseUrl)).map(({name}) => ({name, displayName:null}))
          : await listCloudAiModels(provider);
        if (current()) setModels(list);
      })}>读取模型列表</button>
      <button type="button" disabled={busy || !model.trim()} onClick={() => void run(async current => {
        if (beforePreview && !(await beforePreview())) throw new Error("请先保存当前正文，再查看发送范围");
        if (!current()) return;
        const result = await invoke<Preview>("prepare_private_title", { token, libraryId, documentId, provider, model, baseUrl });
        if (current()) setPreview(result);
      })}>查看发送范围</button>
    </>}
    <button type="button" onClick={dismiss}>取消</button>
    {error && <p role="alert">{error}</p>}
  </section>;
}
