import { useEffect, useState, type ReactNode } from "react";
import { OperationNotice, useOperationNotice } from "./OperationNotice";
import type {
  AiConnectionState,
  AiGenerationControls,
  AiJobKind,
  AiProvider,
  AiProviderModel,
  CloudAiProvider,
  EmbeddingIndexStatus,
  OllamaModel,
  OllamaSettings,
  PolishStrength
} from "../types";
import {
  POLISH_STRENGTH_OPTIONS,
  PROTECTED_TERM_CHARACTER_LIMIT,
  PROTECTED_TERM_COUNT_LIMIT,
  PROTECTED_TERMS_TEXT_LIMIT,
  aiGenerationControlCapabilities,
  parseProtectedTerms,
  protectedTermsValidationError
} from "../utils/aiSettings";
import {
  AI_PROMPT_SPECS,
  AI_TASK_INSTRUCTION_CHARACTER_LIMIT
} from "../utils/aiPrompts";
import { isLocalEmbeddingEndpoint } from "../utils/embeddingMaintenance";
import { AI_TASKS } from "../utils/aiQueue";
import { DialogPresentation } from "./DialogPresentation";
import "./AiModelPicker.css";
import { modelDisplayName } from "../utils/aiModelCatalog";
import { ask } from "./AskDialog";
import { Icon } from "./Icon";
import { SettingsGroup, ToggleRow } from "./SettingsRows";
import { dateLocale } from "../i18n/language";

interface AiSettingsDialogProps {
  /** Opens the full list of models beside `anchor`; `everyTask` sets them all. The choice arrives through `settings`. */
  onPickModel?: (kind: AiJobKind, anchor: HTMLElement, everyTask?: boolean, provider?: AiProvider) => void;
  settings: OllamaSettings;
  models: OllamaModel[];
  cloudModels: Record<CloudAiProvider, AiProviderModel[]>;
  cloudCredentials: Record<CloudAiProvider, boolean>;
  cloudCredentialsLoading: boolean;
  cloudBusyProvider: CloudAiProvider | null;
  cloudErrors: Partial<Record<CloudAiProvider, string>>;
  connectionState: AiConnectionState;
  error: string | null;
  connectionError?: string | null;
  /** Why a chosen model cannot run now. */
  taskProblem?: (kind: AiJobKind) => string | null;
  embeddingIndexStatus: EmbeddingIndexStatus | null;
  embeddingIndexLoading: boolean;
  embeddingIndexBusy: boolean;
  embeddingIndexError: string | null;
  onBaseUrlChange: (value: string) => void;
  onGenerationControlsChange: (kind: AiJobKind, value: AiGenerationControls) => void;
  onEmbeddingModelChange: (value: string) => void;
  onSemanticSearchEnabledChange: (enabled: boolean) => void;
  onPolishStrengthChange: (value: PolishStrength) => void;
  onTaskInstructionChange: (kind: AiJobKind, value: string) => void;
  onProtectedTermsChange: (value: string) => void;
  onRefresh: () => void;
  onRefreshCloudModels: (provider: CloudAiProvider) => void;
  onSaveCloudCredential: (provider: CloudAiProvider, apiKey: string) => Promise<boolean>;
  onDeleteCloudCredential: (provider: CloudAiProvider) => Promise<boolean>;
  onRefreshEmbeddingIndex: () => void;
  onRebuildEmbeddingIndex: () => void;
  onDeleteEmbeddingIndex: () => void;
  onClose: () => void;
  embedded?: boolean;
  /** Reminders that concern this section. */
  notice?: ReactNode;
  /** Titles proposed while idle, set up beside the model that writes them. */
  drafting?: ReactNode;
}

const PROVIDERS: AiProvider[] = ["ollama", "openai", "gemini", "claude"];
const CLOUD_PROVIDERS: CloudAiProvider[] = ["openai", "gemini", "claude"];
const PROVIDER_LABELS: Record<AiProvider, string> = {
  ollama: "Ollama（本机）",
  openai: "OpenAI",
  gemini: "Google",
  claude: "Anthropic"
};
const TASK_LABELS: Record<AiJobKind, string> = {
  title: "生成标题",
  polish: "润色",
  organization: "整理标签"
};

function indexedTimeLabel(timestamp: number | null): string {
  if (!timestamp) return "尚未建立";
  return new Intl.DateTimeFormat(dateLocale, {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  }).format(timestamp);
}

export function AiSettingsDialog({
  onPickModel,
  drafting,
  settings,
  models,
  cloudModels,
  cloudCredentials,
  cloudCredentialsLoading,
  cloudBusyProvider,
  cloudErrors,
  connectionState,
  error,
  connectionError,
  taskProblem,
  embeddingIndexStatus,
  embeddingIndexLoading,
  embeddingIndexBusy,
  embeddingIndexError,
  onBaseUrlChange,
  onGenerationControlsChange,
  onEmbeddingModelChange,
  onSemanticSearchEnabledChange,
  onPolishStrengthChange,
  onTaskInstructionChange,
  onProtectedTermsChange,
  onRefresh,
  onRefreshCloudModels,
  onSaveCloudCredential,
  onDeleteCloudCredential,
  onRefreshEmbeddingIndex,
  onRebuildEmbeddingIndex,
  onDeleteEmbeddingIndex,
  onClose,
  embedded = false, notice
}: AiSettingsDialogProps) {
  const [credentialDrafts, setCredentialDrafts] = useState<Record<CloudAiProvider, string>>({
    openai: "",
    gemini: "",
    claude: ""
  });
  const [credentialNotice, setCredentialNotice] = useOperationNotice();
  const checking = connectionState === "checking";
  const credentialsBusy = cloudBusyProvider !== null;
  const protectedTerms = parseProtectedTerms(settings.protectedTerms);
  const protectedTermsError = protectedTermsValidationError(protectedTerms);
  const embeddingModels = models;
  const automaticEmbeddingMaintenanceAvailable = isLocalEmbeddingEndpoint(settings.baseUrl);
  const taskRows = AI_TASKS.map(kind => ({ kind, provider: settings[`${kind}Provider`], model: settings[`${kind}Model`].trim(), controls: settings[`${kind}Controls`] }));
  // Most people want one model for everything; separate ones are a choice, not a form to fill in.
  const shared = taskRows.every(task => task.provider === taskRows[0].provider && task.model === taskRows[0].model);
  const [separateWanted, setSeparateWanted] = useState<boolean | null>(null);
  // Looking at them as one changes none of them; only choosing a model for all does.
  const separate = separateWanted ?? !shared;
  const changeControls = (kind: AiJobKind, controls: AiGenerationControls) => {
    for (const row of separate ? taskRows.filter(task => task.kind === kind) : taskRows) onGenerationControlsChange(row.kind, controls);
  };
  useEffect(() => { onRefreshEmbeddingIndex(); }, []);
  const visibleModelRows = separate ? taskRows : taskRows.slice(0, 1);
  const modelChosen = taskRows.some(task => task.model);
  const cloudUsed = CLOUD_PROVIDERS.filter(provider => taskRows.some(task => task.model && task.provider === provider));
  const serviceState = (provider: AiProvider): [string, string] => provider === "ollama"
    ? checking ? ["", "正在检查…"] : connectionState === "connected" ? ["is-connected", `已连接 · ${models.length} 个模型`]
      : connectionState === "error" ? ["is-error", "不可用"] : ["", "尚未检查"]
    : cloudCredentialsLoading ? ["", "正在读取…"] : cloudBusyProvider === provider ? ["", "处理中…"] : cloudErrors[provider] ? ["is-error", "有问题"]
      : !cloudCredentials[provider] ? ["", "未配置"]
      // A saved key says nothing yet about whether the service accepts it.
      : cloudModels[provider].length ? ["is-connected", `已保存密钥 · ${cloudModels[provider].length} 个模型`] : ["", "已保存密钥"];
  // From a service straight to its models, where one choice is enough.
  const pickFrom = (provider: AiProvider) => onPickModel && !separate && <button type="button"
    onClick={event => onPickModel(taskRows[0].kind, event.currentTarget, true, provider)}>选它的模型…</button>;
  const connection = (provider: AiProvider) => {
    if (provider === "ollama") return <div className="ai-credential-row" key={provider}>
      <div><strong>地址</strong></div>
      <input
        id="ai-interface-ollama"
        aria-label="Ollama 服务地址"
        value={settings.baseUrl}
        disabled={checking}
        spellCheck={false}
        onChange={(event) => onBaseUrlChange(event.target.value)}
        placeholder="http://127.0.0.1:11434"
      />
      <div className="ai-credential-actions">
        <button type="button" disabled={checking} onClick={onRefresh}>{checking ? "检查中" : "检查连接"}</button>
        {connectionState === "connected" && models.length > 0 && pickFrom(provider)}
      </div>
      {connectionError && !checking && <div className="ai-inline-error" role="alert">{connectionError}</div>}
    </div>;
        const busy = cloudBusyProvider === provider;
        const configured = cloudCredentials[provider];
        return (
          <div className="ai-credential-row" key={provider}>
            <div>
              <strong title="密钥存进 Windows 凭据管理器">API 密钥</strong>
            </div>
            <input
              id={`ai-interface-${provider}`}
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={credentialDrafts[provider]}
              disabled={credentialsBusy}
              aria-label={`${PROVIDER_LABELS[provider]} 新 API 密钥`}
              placeholder={configured ? "粘贴新密钥可替换" : "粘贴 API 密钥"}
              onChange={(event) => {
                const value = event.target.value;
                setCredentialDrafts((current) => ({ ...current, [provider]: value }));
              }}
            />
            <div className="ai-credential-actions">
              {(busy || !configured || credentialDrafts[provider].trim()) && <button
                type="button"
                disabled={credentialsBusy || !credentialDrafts[provider].trim()}
                onClick={() => void (async () => {
                  setCredentialNotice(null);
                  if (await onSaveCloudCredential(provider, credentialDrafts[provider])) {
                    setCredentialDrafts((current) => ({ ...current, [provider]: "" }));
                    setCredentialNotice(`${PROVIDER_LABELS[provider]} 密钥已保存`);
                  }
                })()}
              >
                {busy ? "处理中…" : configured ? "替换" : "保存"}
              </button>}
              {configured && <>{!cloudErrors[provider] && pickFrom(provider)}<button
                type="button"
                disabled={credentialsBusy}
                onClick={() => onRefreshCloudModels(provider)}
              >
                刷新模型
              </button>
              <button
                type="button"
                className="is-danger"
                disabled={credentialsBusy}
                onClick={() => void (async () => {
                  if (!await ask({ title: `移除 ${PROVIDER_LABELS[provider]} 密钥？`, confirm: "移除", danger: true })) return;
                  setCredentialNotice(null);
                  if (await onDeleteCloudCredential(provider)) {
                    setCredentialNotice(`${PROVIDER_LABELS[provider]} 密钥已移除。`);
                  }
                })()}
              >
                移除
              </button></>}
            </div>
            {cloudErrors[provider] && (
              <div className="ai-inline-error" role="alert">{cloudErrors[provider]}</div>
            )}
          </div>
        );
  };
  return (
    <DialogPresentation embedded={embedded} onClose={onClose}>
      <section
        className={`vault-dialog ai-settings-dialog${embedded ? " settings-embedded-dialog" : ""}`}
        role={embedded ? "region" : "dialog"}
        aria-modal={embedded ? undefined : "true"}
        aria-labelledby="ai-settings-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="vault-dialog__header">
          <div>
            <h2 id="ai-settings-title">AI</h2>
          </div>
          <button type="button" className={`dialog-close${embedded ? " is-back" : ""}`} aria-label={embedded ? "返回设置首页" : "关闭 AI 设置"} onClick={onClose}><Icon name={embedded ? "chevronLeft" : "close"} size={18} /></button>
        </header>
        <div className="vault-dialog__body ai-settings-body">
          {notice}
          {error && <div className="ai-inline-error" role="alert">{error}</div>}
          <section className="settings-group" aria-labelledby="task-models-title">
            <h4 id="task-models-title">默认模型</h4>
            <div className="settings-rows">
              {visibleModelRows.map(task => {
                const label = separate ? TASK_LABELS[task.kind] : "全部任务", mixed = !separate && !shared;
                const problem = (separate ? [task] : taskRows).map(row => row.model && taskProblem?.(row.kind)).find(Boolean);
                const controlCapabilities = aiGenerationControlCapabilities(task.provider, task.model);
                return <div className="ai-default-model" data-task-kind={separate ? task.kind : "all"} key={task.kind}>
                  <div><strong>{label}</strong>{!separate && <small>{mixed
                    ? `现在各用各的：${taskRows.map(row => `${TASK_LABELS[row.kind]} ${row.model ? modelDisplayName(row.model) : "没选"}`).join("、")}`
                    : taskRows.map(row => TASK_LABELS[row.kind]).join("、")}</small>}</div>
                  <button type="button" className={`ai-default-model__choice${task.model && !mixed ? "" : " is-unset"}`} aria-haspopup="dialog" aria-expanded="false"
                    aria-label={`${label}的默认模型：${mixed ? "各不相同" : task.model ? `${PROVIDER_LABELS[task.provider]} ${task.model}` : "尚未选择"}`} title={mixed ? undefined : task.model || undefined}
                    onClick={event => onPickModel?.(task.kind, event.currentTarget, !separate)}>
                    <span>{mixed ? "选一个给全部任务" : task.model ? modelDisplayName(task.model) : "选择模型"}</span>
                    {task.model && !mixed && <small>{PROVIDER_LABELS[task.provider]}</small>}<Icon name="chevronDown" size={14} />
                  </button>
                  {problem && <div className="ai-inline-error" role="alert">{problem}</div>}
                  {task.model && !mixed && task.provider !== "ollama" && <details className="ai-generation-controls">
                    <summary>高级控制</summary>
                    {!controlCapabilities.reasoningEffort && !controlCapabilities.outputVerbosity && <span>这个模型没有可调的选项。</span>}
                    {controlCapabilities.reasoningEffort && <label>
                      <span>推理强度</span>
                      <select value={task.controls.reasoningEffort} onChange={event => changeControls(task.kind, {
                        ...task.controls, reasoningEffort: event.target.value as AiGenerationControls["reasoningEffort"] })}>
                        <option value="automatic">自动（提供器默认）</option>
                        <option value="low">低 · 更快</option>
                        <option value="medium">中 · 平衡</option>
                        <option value="high">高 · 更仔细</option>
                      </select>
                    </label>}
                    {controlCapabilities.outputVerbosity && <label>
                      <span>输出详略度</span>
                      <select value={task.controls.outputVerbosity} onChange={event => changeControls(task.kind, {
                        ...task.controls, outputVerbosity: event.target.value as AiGenerationControls["outputVerbosity"] })}>
                        <option value="automatic">自动</option>
                        <option value="low">简短</option>
                        <option value="medium">普通</option>
                        <option value="high">详细</option>
                      </select>
                    </label>}
                  </details>}
                </div>;
              })}
              <ToggleRow label="每项任务分别选模型" checked={separate} onToggle={() => setSeparateWanted(!separate)} />
            </div>
            {cloudUsed.length > 0 && <div className="ai-setting-help">运行任务时，正文会发送给所选的服务商（{cloudUsed.map(provider => PROVIDER_LABELS[provider]).join("、")}）。</div>}
          </section>
          <section className="settings-group" aria-labelledby="ai-services-title">
            <h4 id="ai-services-title">服务与密钥</h4>
            <div className="settings-rows">
              {PROVIDERS.map(provider => {
                const [tone, state] = serviceState(provider);
                return <details className="ai-task-details" key={provider} onToggle={event => {
                  // Opening a service shows whether its key works, as looking at it in the picker does.
                  if (event.currentTarget.open && provider !== "ollama" && cloudCredentials[provider] && !cloudModels[provider].length && !cloudErrors[provider] && !credentialsBusy) onRefreshCloudModels(provider);
                }}>
                  <summary>{PROVIDER_LABELS[provider]}<small className={`ai-connection-state ${tone}`}
                    title={(provider === "ollama" ? connectionError : cloudErrors[provider]) || undefined}>{state}</small></summary>
                  <div>{connection(provider)}</div>
                </details>;
              })}
            </div>
            <OperationNotice notice={credentialNotice} className="ai-setting-help" />
          </section>
          {/* What AI does can wait until there is a model to do it. */}
          {modelChosen && <SettingsGroup title="润色">
            <label className="ai-task-strength">
              <span><strong>润色程度</strong><small>{POLISH_STRENGTH_OPTIONS.find(option => option.value === settings.polishStrength)?.description}</small></span>
              <select
                value={settings.polishStrength}
                disabled={checking}
                onChange={(event) => onPolishStrengthChange(event.target.value as PolishStrength)}
              >
                {POLISH_STRENGTH_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>{option.label}</option>
                ))}
              </select>
            </label>
          </SettingsGroup>}
          {modelChosen && drafting}
          <details className="settings-more" open={Boolean(protectedTermsError || embeddingIndexError) || undefined}><summary>高级</summary>
          {modelChosen && <SettingsGroup title="指令">
            <details className="ai-task-details" open={Boolean(protectedTermsError) || undefined}>
              <summary>润色时不改的词{protectedTerms.length > 0 && <small>{protectedTerms.length} 个</small>}</summary>
              <label className="ai-setting-field">
                <span>
                  每行一个，区分大小写。润色后有出入时整份不采用
                  <small>{protectedTerms.length}/{PROTECTED_TERM_COUNT_LIMIT}</small>
                </span>
                <textarea
                  value={settings.protectedTerms}
                  maxLength={PROTECTED_TERMS_TEXT_LIMIT}
                  rows={5}
                  disabled={checking}
                  aria-invalid={Boolean(protectedTermsError)}
                  onChange={(event) => onProtectedTermsChange(event.target.value)}
                  placeholder={"ThoughtRail\n魔兽世界\n阿尔萨斯"}
                />
              </label>
              {protectedTermsError && <div className="ai-inline-error">{protectedTermsError}</div>}
            </details>
            {taskRows.map(({ kind }) => {
              const instruction = settings.taskInstructions[kind], standard = AI_PROMPT_SPECS[kind].defaultInstruction;
              return <details className="ai-task-details" key={kind}>
                <summary>{TASK_LABELS[kind]}的指令{instruction !== standard && <small>已改</small>}</summary>
                <label className="ai-setting-field">
                  <span>
                    写给模型
                    <small>{instruction.length}/{AI_TASK_INSTRUCTION_CHARACTER_LIMIT}</small>
                  </span>
                  <textarea
                    value={instruction}
                    maxLength={AI_TASK_INSTRUCTION_CHARACTER_LIMIT}
                    rows={4}
                    disabled={checking}
                    onChange={(event) => onTaskInstructionChange(kind, event.target.value)}
                  />
                </label>
                <button type="button" disabled={checking || instruction === standard}
                  onClick={() => onTaskInstructionChange(kind, standard)}>恢复默认</button>
              </details>;
            })}
          </SettingsGroup>}
          <section className="settings-group" aria-labelledby="semantic-index-title">
            <h4 id="semantic-index-title">语义搜索</h4>
            <div className="settings-rows">
            <ToggleRow label="搜索时默认使用" checked={settings.semanticSearchEnabled} disabled={embeddingIndexBusy}
              onToggle={() => onSemanticSearchEnabledChange(!settings.semanticSearchEnabled)} />
            <div className="ai-provider-section">
            <label className="ai-setting-field">
              <span>向量模型</span>
              <input value={settings.embeddingModel} list="ai-embedding-models"
                disabled={embeddingIndexBusy} spellCheck={false}
                placeholder="输入或选择模型 ID"
                onChange={(event) => onEmbeddingModelChange(event.target.value)} />
              <datalist id="ai-embedding-models">
                {embeddingModels.map((model) => <option key={model.name} value={model.name} />)}
              </datalist>
            </label>
            {!automaticEmbeddingMaintenanceAvailable && <div className="ai-setting-help">这个地址不在本机，正文不会自动发送；需要时手动重建索引。</div>}
            <div className="ai-setting-help">
              {embeddingIndexLoading ? "正在读取索引状态…" : `已建立 ${embeddingIndexStatus?.indexedDocumentCount ?? 0} / ${embeddingIndexStatus?.totalDocumentCount ?? 0} 篇${
                embeddingIndexStatus?.lastIndexedAt ? ` · 上次完成 ${indexedTimeLabel(embeddingIndexStatus.lastIndexedAt)}` : ""}`}
            </div>
            {Boolean(embeddingIndexStatus?.outdatedDocumentCount) && (
              <div className="ai-setting-help">
                {embeddingIndexStatus?.outdatedDocumentCount} 篇有变化，等待更新。
              </div>
            )}
            {(embeddingIndexBusy || embeddingIndexStatus?.maintenanceState === "updating") && (
              <div className="ai-setting-help" role="status">
                正在更新，搜索照常可用。
              </div>
            )}
            {Boolean(embeddingIndexStatus?.storedChunkCount) &&
              settings.embeddingModel &&
              !embeddingIndexStatus?.storedModels.includes(settings.embeddingModel) && (
                <div className="ai-setting-help">
                  现有缓存由 {embeddingIndexStatus?.storedModels.join("、")} 生成，换模型后要重建。
                </div>
              )}
            {embeddingIndexError && <div className="ai-inline-error" role="alert">{embeddingIndexError}</div>}
            {!embeddingIndexError &&
              embeddingIndexStatus?.maintenanceState === "failed" &&
              embeddingIndexStatus.lastMaintenanceError && (
                <div className="ai-inline-error" role="alert">
                  自动更新失败：{embeddingIndexStatus.lastMaintenanceError}
                </div>
              )}
            {embeddingIndexStatus?.maintenanceState === "failed" && <div className="ai-setting-help">
              {embeddingIndexStatus.nextAttemptAt ? `下次自动尝试：${new Date(embeddingIndexStatus.nextAttemptAt).toLocaleString(dateLocale)}`
                : "自动更新已暂停，修正后手动重建一次即可恢复。"}
            </div>}
            <div className="semantic-index-actions">
              <button
                type="button"
                className="is-primary"
                disabled={embeddingIndexBusy || !settings.embeddingModel || connectionState !== "connected"}
                onClick={onRebuildEmbeddingIndex}
              >
                {embeddingIndexBusy ? "正在后台重建…" : "重建索引"}
              </button>
              <button
                type="button"
                className="is-danger"
                disabled={embeddingIndexBusy || !embeddingIndexStatus?.storedChunkCount}
                onClick={onDeleteEmbeddingIndex}
              >
                删除索引
              </button>
            </div>
            </div>
            </div>
          </section>
          </details>
        </div>
      </section>
    </DialogPresentation>
  );
}
