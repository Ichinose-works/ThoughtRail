import { useCallback, useEffect, useRef, useState } from "react";
import {
  type AiDocumentSource,
  cancelAiTask,
  deleteCloudCredential,
  generateAiOrganization,
  generateAiPolish,
  generateAiTitle,
  listCloudAiModels,
  listCloudCredentialStatuses,
  saveCloudCredential,
  validateLocalPolishProtectedTerms
} from "../services/ai";
import type {
  AiConnectionState,
  AiGenerationControls,
  AiJobKind,
  AiModelSelection,
  AiPromptSnapshot,
  AiProvider,
  AiProviderModel,
  CloudAiProvider,
  OllamaModel,
  OllamaSettings,
  OrganizationProposal,
  PolishStrength,
  PolishProposal,
  ThoughtDocument,
  TitleCandidate
} from "../types";
import {
  AI_SETTINGS_STORAGE_KEY as SETTINGS_KEY,
  DEFAULT_OLLAMA_SETTINGS,
  migrateOllamaSettings,
  parseProtectedTerms,
  protectedTermsValidationError
} from "../utils/aiSettings";
import { aiPromptSnapshot } from "../utils/aiPrompts";

import { probeKey, probeModels, readProbe } from "../services/localModelProbe";
import { observeSettingChange, signalSettingChange } from "../services/settingsSync";

const CREDENTIAL_CHANGE = "thoughtrail.ai.credential-change";
const PREVIOUS_SETTINGS_KEY = "thoughtrail.ai.settings.v7";
const PREVIOUS_V6_SETTINGS_KEY = "thoughtrail.ai.settings.v6";
const PREVIOUS_V5_SETTINGS_KEY = "thoughtrail.ollama.settings.v5";
const PREVIOUS_V4_SETTINGS_KEY = "thoughtrail.ollama.settings.v4";
const PREVIOUS_V3_SETTINGS_KEY = "thoughtrail.ollama.settings.v3";
const PREVIOUS_V2_SETTINGS_KEY = "thoughtrail.ollama.settings.v2";
const LEGACY_SETTINGS_KEY = "thoughtrail.ollama.settings.v1";

interface ActiveAiTask {
  id: string;
  kind: "title" | "polish" | "organization";
  provider: AiProvider;
  model: string;
  cancelling: boolean;
}

const CLOUD_PROVIDERS: CloudAiProvider[] = ["openai", "gemini", "claude"];
const EMPTY_CLOUD_MODELS: Record<CloudAiProvider, AiProviderModel[]> = {
  openai: [],
  gemini: [],
  claude: []
};
const EMPTY_CLOUD_CREDENTIALS: Record<CloudAiProvider, boolean> = {
  openai: false,
  gemini: false,
  claude: false
};

export const AI_PROVIDER_LABELS: Record<AiProvider, string> = {
  ollama: "Ollama",
  openai: "OpenAI",
  gemini: "Google",
  claude: "Anthropic"
};

export function loadSettings(): OllamaSettings {
  try {
    const stored = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "null") as Partial<OllamaSettings> | null;
    const previous = JSON.parse(localStorage.getItem(PREVIOUS_SETTINGS_KEY) ?? "null") as Partial<OllamaSettings> | null;
    const previousV6 = JSON.parse(localStorage.getItem(PREVIOUS_V6_SETTINGS_KEY) ?? "null") as Partial<OllamaSettings> | null;
    const previousV5 = JSON.parse(localStorage.getItem(PREVIOUS_V5_SETTINGS_KEY) ?? "null") as Partial<OllamaSettings> | null;
    const previousV4 = JSON.parse(localStorage.getItem(PREVIOUS_V4_SETTINGS_KEY) ?? "null") as Partial<OllamaSettings> | null;
    const previousV3 = JSON.parse(localStorage.getItem(PREVIOUS_V3_SETTINGS_KEY) ?? "null") as Partial<OllamaSettings> | null;
    const previousV2 = JSON.parse(localStorage.getItem(PREVIOUS_V2_SETTINGS_KEY) ?? "null") as Partial<OllamaSettings> | null;
    const legacy = JSON.parse(localStorage.getItem(LEGACY_SETTINGS_KEY) ?? "null") as {
      baseUrl?: unknown;
      model?: unknown;
    } | null;
    const migrated = migrateOllamaSettings(
      stored ?? previous ?? previousV6 ?? previousV5 ?? previousV4 ?? previousV3 ?? previousV2,
      legacy
    );
    persistLocalAiSettings(migrated);
    return migrated;
  } catch {
    return DEFAULT_OLLAMA_SETTINGS;
  }
}

export function persistLocalAiSettings(
  settings: OllamaSettings,
  storage?: Pick<Storage, "setItem">
): boolean {
  try {
    const target = storage ?? window.localStorage;
    target.setItem(SETTINGS_KEY, JSON.stringify(settings));
    return true;
  } catch {
    return false;
  }
}

function persistSettings(settings: OllamaSettings): void {
  persistLocalAiSettings(settings);
}

export function useLocalAi() {
  const [settings, setSettings] = useState<OllamaSettings>(loadSettings);
  const [models, setModels] = useState<OllamaModel[]>([]);
  const [cloudModels, setCloudModels] = useState<Record<CloudAiProvider, AiProviderModel[]>>(
    EMPTY_CLOUD_MODELS
  );
  const [cloudCredentials, setCloudCredentials] = useState<Record<CloudAiProvider, boolean>>(
    EMPTY_CLOUD_CREDENTIALS
  );
  const [cloudCredentialsLoading, setCloudCredentialsLoading] = useState(true);
  const [cloudBusyProvider, setCloudBusyProvider] = useState<CloudAiProvider | null>(null);
  const cloudOperations = useRef(new Map<symbol, CloudAiProvider>());
  const cloudModelVersion = useRef({ openai: 0, gemini: 0, claude: 0 });
  const [cloudErrors, setCloudErrors] = useState<Partial<Record<CloudAiProvider, string>>>({});
  const [connectionState, setConnectionState] = useState<AiConnectionState>("unchecked");
  const [error, setError] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);
  const [polishing, setPolishing] = useState(false);
  const [organizing, setOrganizing] = useState(false);
  const [activeTask, setActiveTask] = useState<ActiveAiTask | null>(null);
  const activeTaskRef = useRef<ActiveAiTask | null>(null);
  const transitioningWindowRef = useRef(false);
  const activeTaskSettledWaitersRef = useRef(new Set<(settled: boolean) => void>());
  const connectionRequestRef = useRef(0);
  const [connectionError, setConnectionError] = useState<string | null>(null);

  const notifyActiveTaskSettled = useCallback(() => {
    const waiters = [...activeTaskSettledWaitersRef.current];
    activeTaskSettledWaitersRef.current.clear();
    for (const waiter of waiters) waiter(true);
  }, []);

  const waitForActiveTaskToSettle = useCallback((): Promise<boolean> => {
    if (!activeTaskRef.current) return Promise.resolve(true);
    return new Promise((resolve) => {
      const waiter = (settled: boolean) => {
        window.clearTimeout(timeout);
        activeTaskSettledWaitersRef.current.delete(waiter);
        resolve(settled);
      };
      const timeout = window.setTimeout(() => {
        waiter(!activeTaskRef.current);
      }, 15_000);
      activeTaskSettledWaitersRef.current.add(waiter);
      if (!activeTaskRef.current) waiter(true);
    });
  }, []);

  useEffect(() => () => {
    const waiters = [...activeTaskSettledWaitersRef.current];
    activeTaskSettledWaitersRef.current.clear();
    for (const waiter of waiters) waiter(false);
  }, []);

  const changeBaseUrl = useCallback((baseUrl: string) => {
    setSettings((current) => {
      const next = { ...current, baseUrl };
      persistSettings(next);
      return next;
    });
    setModels([]);
    setConnectionState("unchecked");
    setError(null);
  }, []);

  const changeTaskModel = useCallback((kind: AiJobKind, { provider, model }: AiModelSelection) => {
    setSettings((current) => {
      let latest = current;
      try {
        const stored = localStorage.getItem(SETTINGS_KEY);
        if (stored) latest = migrateOllamaSettings(JSON.parse(stored), null);
      } catch { /* Continue with the preferences available in this window. */ }
      const next = { ...latest, [`${kind}Provider`]: provider, [`${kind}Model`]: model };
      persistSettings(next);
      return next;
    });
  }, []);

  const changeTitleProvider = useCallback((titleProvider: AiProvider) => {
    setSettings((current) => {
      const next = { ...current, titleProvider, titleModel: "" };
      persistSettings(next);
      return next;
    });
  }, []);

  const changePolishProvider = useCallback((polishProvider: AiProvider) => {
    setSettings((current) => {
      const next = { ...current, polishProvider, polishModel: "" };
      persistSettings(next);
      return next;
    });
  }, []);

  const changeOrganizationProvider = useCallback((organizationProvider: AiProvider) => {
    setSettings((current) => {
      const next = { ...current, organizationProvider, organizationModel: "" };
      persistSettings(next);
      return next;
    });
  }, []);

  const changeTitleModel = useCallback((titleModel: string) => {
    setSettings((current) => {
      const next = { ...current, titleModel };
      persistSettings(next);
      return next;
    });
  }, []);

  const changePolishModel = useCallback((polishModel: string) => {
    setSettings((current) => {
      const next = { ...current, polishModel };
      persistSettings(next);
      return next;
    });
  }, []);

  const changeOrganizationModel = useCallback((organizationModel: string) => {
    setSettings((current) => {
      const next = { ...current, organizationModel };
      persistSettings(next);
      return next;
    });
  }, []);

  const changeGenerationControls = useCallback((
    kind: AiJobKind,
    controls: AiGenerationControls
  ) => {
    setSettings((current) => {
      const key = kind === "title"
        ? "titleControls"
        : kind === "polish"
          ? "polishControls"
          : "organizationControls";
      const next = { ...current, [key]: controls };
      persistSettings(next);
      return next;
    });
  }, []);

  const changeEmbeddingModel = useCallback((embeddingModel: string) => {
    setSettings((current) => {
      const next = { ...current, embeddingModel };
      persistSettings(next);
      return next;
    });
  }, []);

  const changeSemanticSearchEnabled = useCallback((semanticSearchEnabled: boolean) => {
    setSettings((current) => {
      const next = { ...current, semanticSearchEnabled };
      persistSettings(next);
      return next;
    });
  }, []);

  const changePolishStrength = useCallback((polishStrength: PolishStrength) => {
    setSettings((current) => {
      const next = { ...current, polishStrength };
      persistSettings(next);
      return next;
    });
  }, []);

  const changeTaskInstruction = useCallback((kind: AiJobKind, taskInstruction: string) => {
    setSettings((current) => {
      const next = {
        ...current,
        taskInstructions: { ...current.taskInstructions, [kind]: taskInstruction }
      };
      persistSettings(next);
      return next;
    });
  }, []);

  const changeProtectedTerms = useCallback((protectedTerms: string) => {
    setSettings((current) => {
      const next = { ...current, protectedTerms };
      persistSettings(next);
      return next;
    });
  }, []);

  const applyProbe = useCallback((result: Awaited<ReturnType<typeof probeModels>>) => {
    setModels(result.models);
    setConnectionState(result.problem ? "error" : "connected");
    setConnectionError(result.problem);
  }, []);
  const refreshModels = useCallback(async (automatic = false) => {
    const requestId = ++connectionRequestRef.current;
    setConnectionState("checking");
    const result = await probeModels(settings.baseUrl, automatic);
    if (requestId !== connectionRequestRef.current) return [];
    applyProbe(result);
    return result.models;
  }, [settings.baseUrl, applyProbe]);

  useEffect(() => {
    const key = probeKey(settings.baseUrl);
    const stop = observeSettingChange(key, () => {
      const result = readProbe(key);
      if (result) applyProbe(result);
    });
    setConnectionError(null);
    void refreshModels(true);
    return () => { stop(); connectionRequestRef.current++; };
  }, [refreshModels, settings.baseUrl, applyProbe]);
  useEffect(() => {
    if (connectionState !== "error") return;
    const timer = window.setTimeout(() => { void refreshModels(true); }, 30000);
    const retry = () => { void refreshModels(true); };
    window.addEventListener("focus", retry);
    return () => { window.clearTimeout(timer); window.removeEventListener("focus", retry); };
  }, [connectionState, refreshModels]);
  useEffect(() => {
    const sync = (event: StorageEvent) => { if (event.key === SETTINGS_KEY) setSettings(loadSettings()); };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, []);

  const refreshCloudCredentialStatuses = useCallback(async () => {
    setCloudCredentialsLoading(true);
    try {
      const statuses = await listCloudCredentialStatuses();
      const next = { ...EMPTY_CLOUD_CREDENTIALS };
      for (const status of statuses) next[status.provider] = status.configured;
      setCloudCredentials(next);
      return next;
    } catch (caught) {
      setError(String(caught));
      return { ...EMPTY_CLOUD_CREDENTIALS };
    } finally {
      setCloudCredentialsLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshCloudCredentialStatuses();
    return observeSettingChange(CREDENTIAL_CHANGE, () => {
      for (const provider of CLOUD_PROVIDERS) cloudModelVersion.current[provider]++;
      setCloudModels(EMPTY_CLOUD_MODELS);
      setCloudErrors({});
      void refreshCloudCredentialStatuses();
    });
  }, [refreshCloudCredentialStatuses]);

  const startCloudOperation = useCallback((provider: CloudAiProvider) => {
    const token = Symbol();
    cloudOperations.current.set(token, provider);
    setCloudBusyProvider(provider);
    return () => {
      cloudOperations.current.delete(token);
      setCloudBusyProvider(cloudOperations.current.values().next().value ?? null);
    };
  }, []);

  const refreshCloudModels = useCallback(async (provider: CloudAiProvider) => {
    const finish = startCloudOperation(provider);
    const version = ++cloudModelVersion.current[provider];
    setCloudErrors((current) => ({ ...current, [provider]: undefined }));
    try {
      const available = await listCloudAiModels(provider);
      if (version !== cloudModelVersion.current[provider]) return [];
      setCloudModels((current) => ({ ...current, [provider]: available }));
      return available;
    } catch (caught) {
      if (version !== cloudModelVersion.current[provider]) return [];
      const message = String(caught);
      setCloudErrors((current) => ({ ...current, [provider]: message }));
      return [];
    } finally {
      finish();
    }
  }, [startCloudOperation]);

  const storeCloudCredential = useCallback(async (
    provider: CloudAiProvider,
    apiKey: string
  ) => {
    const finish = startCloudOperation(provider);
    const version = ++cloudModelVersion.current[provider];
    setCloudErrors((current) => ({ ...current, [provider]: undefined }));
    try {
      const status = await saveCloudCredential(provider, apiKey);
      signalSettingChange(CREDENTIAL_CHANGE);
      setCloudCredentials((current) => ({ ...current, [provider]: status.configured }));
      setCloudModels((current) => ({ ...current, [provider]: [] }));
      try {
        const available = await listCloudAiModels(provider);
        if (version === cloudModelVersion.current[provider]) {
          setCloudModels((current) => ({ ...current, [provider]: available }));
        }
      } catch (caught) {
        if (version === cloudModelVersion.current[provider]) {
          setCloudErrors((current) => ({
            ...current,
            [provider]: `密钥已经安全保存，但模型列表读取失败：${String(caught)}`
          }));
        }
      }
      return true;
    } catch (caught) {
      setCloudErrors((current) => ({ ...current, [provider]: String(caught) }));
      return false;
    } finally {
      finish();
    }
  }, [startCloudOperation]);

  const removeCloudCredential = useCallback(async (provider: CloudAiProvider) => {
    const finish = startCloudOperation(provider);
    cloudModelVersion.current[provider]++;
    setCloudErrors((current) => ({ ...current, [provider]: undefined }));
    try {
      const status = await deleteCloudCredential(provider);
      signalSettingChange(CREDENTIAL_CHANGE);
      setCloudCredentials((current) => ({ ...current, [provider]: status.configured }));
      setCloudModels((current) => ({ ...current, [provider]: [] }));
      return true;
    } catch (caught) {
      setCloudErrors((current) => ({ ...current, [provider]: String(caught) }));
      return false;
    } finally {
      finish();
    }
  }, [startCloudOperation]);

  const taskConfigurationError = useCallback((
    kind: AiJobKind,
    selection?: { provider?: AiProvider; model?: string }
  ): string | null => {
    const provider = selection?.provider ?? (
      kind === "title"
        ? settings.titleProvider
        : kind === "polish"
          ? settings.polishProvider
          : settings.organizationProvider
    );
    const model = selection?.model ?? (
      kind === "title"
        ? settings.titleModel
        : kind === "polish"
          ? settings.polishModel
          : settings.organizationModel
    );
    if (!model.trim()) return `请先为${kind === "title" ? "标题" : kind === "polish" ? "润色" : "整理"}任务选择模型。`;
    if (provider === "ollama") {
      return connectionState === "connected" ? null : "本地 Ollama 尚未连接。";
    }
    if (cloudCredentialsLoading) return "正在读取 Windows 凭据状态，请稍候。";
    return cloudCredentials[provider] ? null : `尚未保存 ${AI_PROVIDER_LABELS[provider]} API 密钥。`;
  }, [cloudCredentials, cloudCredentialsLoading, connectionState, settings]);

  const generateTitle = useCallback(
    async (
      body: string,
      overrides: {
        source: AiDocumentSource;
        queue?: { id: string; attemptCount: number };
        provider?: AiProvider;
        model?: string;
        controls?: AiGenerationControls;
        promptSnapshot?: AiPromptSnapshot;
      },
      propagateError = false
    ): Promise<TitleCandidate | null> => {
      const provider = overrides?.provider ?? settings.titleProvider;
      const model = overrides?.model ?? settings.titleModel;
      const controls = overrides?.controls ?? settings.titleControls;
      const prompt = overrides?.promptSnapshot ?? aiPromptSnapshot(
        "title",
        settings.taskInstructions.title
      );
      const configurationError = taskConfigurationError("title", { provider, model });
      if (configurationError) {
        if (propagateError) throw new Error(configurationError);
        setError(configurationError);
        return null;
      }
      if (transitioningWindowRef.current) {
        const message = "窗口正在安全收束 AI 任务，暂时不能开始新的生成。";
        if (propagateError) throw new Error(message);
        setError(message);
        return null;
      }
      if (activeTaskRef.current) {
        if (propagateError) throw new Error("另一项 AI 任务尚未结束。");
        return null;
      }
      const task: ActiveAiTask = {
        id: overrides?.queue?.id ?? crypto.randomUUID(),
        kind: "title",
        provider,
        model,
        cancelling: false
      };
      activeTaskRef.current = task;
      setActiveTask(task);
      setGenerating(true);
      setError(null);
      try {
        return await generateAiTitle(
          task.id,
          overrides.source,
          provider,
          settings.baseUrl,
          model,
          body,
          controls,
          prompt,
          overrides?.queue?.attemptCount
        );
      } catch (caught) {
        const message = String(caught);
        if (propagateError) throw new Error(message);
        setError(message.includes("已取消") ? "AI 任务已取消，可以重新生成。" : message);
        return null;
      } finally {
        setGenerating(false);
        if (activeTaskRef.current?.id === task.id) {
          activeTaskRef.current = null;
          setActiveTask(null);
          notifyActiveTaskSettled();
        }
      }
    },
    [
      settings.baseUrl,
      settings.titleControls,
      settings.titleModel,
      settings.titleProvider,
      settings.taskInstructions.title,
      taskConfigurationError,
      notifyActiveTaskSettled
    ]
  );

  const proposePolish = useCallback(
    async (
      text: string,
      overrides: {
        source: AiDocumentSource;
        queue?: { id: string; attemptCount: number };
        provider?: AiProvider;
        model?: string;
        strength?: PolishStrength;
        promptSnapshot?: AiPromptSnapshot;
        controls?: AiGenerationControls;
      },
      propagateError = false
    ): Promise<PolishProposal | null> => {
      const provider = overrides?.provider ?? settings.polishProvider;
      const model = overrides?.model ?? settings.polishModel;
      const strength = overrides?.strength ?? settings.polishStrength;
      const prompt = overrides?.promptSnapshot ?? aiPromptSnapshot(
        "polish",
        settings.taskInstructions.polish
      );
      const controls = overrides?.controls ?? settings.polishControls;
      const configurationError = taskConfigurationError("polish", { provider, model });
      if (configurationError) {
        if (propagateError) throw new Error(configurationError);
        setError(configurationError);
        return null;
      }
      const protectedTerms = parseProtectedTerms(settings.protectedTerms);
      const protectedTermsError = protectedTermsValidationError(protectedTerms);
      if (protectedTermsError) {
        if (propagateError) throw new Error(protectedTermsError);
        setError(protectedTermsError);
        return null;
      }
      if (transitioningWindowRef.current) {
        const message = "窗口正在安全收束 AI 任务，暂时不能开始新的生成。";
        if (propagateError) throw new Error(message);
        setError(message);
        return null;
      }
      if (activeTaskRef.current) {
        if (propagateError) throw new Error("另一项 AI 任务尚未结束。");
        return null;
      }
      const task: ActiveAiTask = {
        id: overrides?.queue?.id ?? crypto.randomUUID(),
        kind: "polish",
        provider,
        model,
        cancelling: false
      };
      activeTaskRef.current = task;
      setActiveTask(task);
      setPolishing(true);
      setError(null);
      try {
        const proposal = await generateAiPolish(
          task.id,
          overrides.source,
          provider,
          settings.baseUrl,
          model,
          text,
          strength,
          controls,
          prompt,
          overrides?.queue?.attemptCount
        );
        await validateLocalPolishProtectedTerms(text, proposal.revisedText, protectedTerms);
        return proposal;
      } catch (caught) {
        const message = String(caught);
        if (propagateError) throw new Error(message);
        setError(message.includes("已取消") ? "AI 任务已取消，可以重新生成。" : message);
        return null;
      } finally {
        setPolishing(false);
        if (activeTaskRef.current?.id === task.id) {
          activeTaskRef.current = null;
          setActiveTask(null);
          notifyActiveTaskSettled();
        }
      }
    },
    [
      settings.baseUrl,
      settings.polishControls,
      settings.polishModel,
      settings.polishProvider,
      settings.polishStrength,
      settings.protectedTerms,
      settings.taskInstructions.polish,
      taskConfigurationError,
      notifyActiveTaskSettled
    ]
  );

  const proposeOrganization = useCallback(
    async (
      document: ThoughtDocument,
      overrides: {
        source: AiDocumentSource;
        queue?: { id: string; attemptCount: number };
        provider?: AiProvider;
        model?: string;
        controls?: AiGenerationControls;
        promptSnapshot?: AiPromptSnapshot;
      },
      propagateError = false
    ): Promise<OrganizationProposal | null> => {
      const provider = overrides?.provider ?? settings.organizationProvider;
      const model = overrides?.model ?? settings.organizationModel;
      const controls = overrides?.controls ?? settings.organizationControls;
      const prompt = overrides?.promptSnapshot ?? aiPromptSnapshot(
        "organization",
        settings.taskInstructions.organization
      );
      const configurationError = taskConfigurationError("organization", { provider, model });
      if (configurationError) {
        if (propagateError) throw new Error(configurationError);
        setError(configurationError);
        return null;
      }
      if (transitioningWindowRef.current) {
        const message = "窗口正在安全收束 AI 任务，暂时不能开始新的生成。";
        if (propagateError) throw new Error(message);
        setError(message);
        return null;
      }
      if (activeTaskRef.current) {
        if (propagateError) throw new Error("另一项 AI 任务尚未结束。");
        return null;
      }
      const task: ActiveAiTask = {
        id: overrides?.queue?.id ?? crypto.randomUUID(),
        kind: "organization",
        provider,
        model,
        cancelling: false
      };
      activeTaskRef.current = task;
      setActiveTask(task);
      setOrganizing(true);
      setError(null);
      try {
        return await generateAiOrganization(
          task.id,
          overrides.source,
          provider,
          settings.baseUrl,
          model,
          document,
          controls,
          prompt,
          overrides?.queue?.attemptCount
        );
      } catch (caught) {
        const message = String(caught);
        if (propagateError) throw new Error(message);
        setError(message.includes("已取消") ? "AI 任务已取消，可以重新生成。" : message);
        return null;
      } finally {
        setOrganizing(false);
        if (activeTaskRef.current?.id === task.id) {
          activeTaskRef.current = null;
          setActiveTask(null);
          notifyActiveTaskSettled();
        }
      }
    },
    [
      settings.baseUrl,
      settings.organizationControls,
      settings.organizationModel,
      settings.organizationProvider,
      settings.taskInstructions.organization,
      taskConfigurationError,
      notifyActiveTaskSettled
    ]
  );

  const cancelActiveTask = useCallback(async () => {
    const task = activeTaskRef.current;
    if (!task || task.cancelling) return false;
    const cancellingTask = { ...task, cancelling: true };
    activeTaskRef.current = cancellingTask;
    setActiveTask(cancellingTask);
    setError(null);
    try {
      const found = await cancelAiTask(task.id);
      if (!found) setError("AI 任务已经结束，无需取消。");
      return found;
    } catch (caught) {
      setError(`无法取消 AI 任务：${String(caught)}`);
      if (activeTaskRef.current?.id === task.id) {
        activeTaskRef.current = task;
        setActiveTask(task);
      }
      return false;
    }
  }, []);

  const prepareForWindowTransition = useCallback(async () => {
    transitioningWindowRef.current = true;
    const task = activeTaskRef.current;
    if (task && !task.cancelling) await cancelActiveTask();
    const settled = await waitForActiveTaskToSettle();
    if (!settled) {
      setError("AI 请求在安全等待时间内没有结束，窗口保持当前想法库。");
    }
    return settled;
  }, [cancelActiveTask, waitForActiveTaskToSettle]);

  const resumeAfterWindowTransitionCancelled = useCallback(() => {
    transitioningWindowRef.current = false;
  }, []);

  const statusText = activeTask
    ? activeTask.cancelling
      ? `${AI_PROVIDER_LABELS[activeTask.provider]} · 正在取消…`
      : activeTask.kind === "title"
        ? `${AI_PROVIDER_LABELS[activeTask.provider]} · 正在生成标题…`
        : activeTask.kind === "polish"
          ? `${AI_PROVIDER_LABELS[activeTask.provider]} · 正在润色…`
          : `${AI_PROVIDER_LABELS[activeTask.provider]} · 正在整理…`
    : `AI · 标题 ${AI_PROVIDER_LABELS[settings.titleProvider]} / 润色 ${AI_PROVIDER_LABELS[settings.polishProvider]} / 整理 ${AI_PROVIDER_LABELS[settings.organizationProvider]}`;
  const selectedProviders = [
    settings.titleProvider,
    settings.polishProvider,
    settings.organizationProvider
  ];
  const configurationState: AiConnectionState = (
    selectedProviders.some((provider) => provider !== "ollama") && cloudCredentialsLoading
  ) || (selectedProviders.includes("ollama") && connectionState === "checking")
    ? "checking"
    : taskConfigurationError("title") ||
        taskConfigurationError("polish") ||
        taskConfigurationError("organization")
      ? "error"
      : "connected";

  return {
    settings,
    models,
    cloudModels,
    cloudCredentials,
    cloudCredentialsLoading,
    cloudBusyProvider,
    cloudErrors,
    connectionState,
    error,
    generating,
    polishing,
    organizing,
    activeTask,
    statusText,
    configurationState,
    changeBaseUrl,
    changeTaskModel,
    changeTitleProvider,
    changeTitleModel,
    changePolishProvider,
    changePolishModel,
    changeOrganizationProvider,
    changeOrganizationModel,
    changeGenerationControls,
    changeEmbeddingModel,
    changeSemanticSearchEnabled,
    changePolishStrength,
    changeTaskInstruction,
    changeProtectedTerms,
    refreshModels,
    refreshCloudCredentialStatuses,
    refreshCloudModels,
    storeCloudCredential,
    removeCloudCredential,
    taskConfigurationError,
    generateTitle,
    proposePolish,
    proposeOrganization,
    cancelActiveTask,
    prepareForWindowTransition,
    resumeAfterWindowTransitionCancelled,
    connectionError,
    clearError: () => setError(null)
  };
}
