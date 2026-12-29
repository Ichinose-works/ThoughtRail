import { useState, type ReactNode } from "react";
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
import { DialogPresentation } from "./DialogPresentation";
import "./AiModelPicker.css";
import { curatedTextModels } from "../utils/aiModelCatalog";
import { ask } from "./AskDialog";
import { Icon } from "./Icon";
import { SettingsGroup, ToggleRow } from "./SettingsRows";

interface AiSettingsDialogProps {
  onPickModel?: (kind: AiJobKind, anchor?: HTMLElement, everyTask?: boolean) => void;
  settings: OllamaSettings;
  models: OllamaModel[];
  cloudModels: Record<CloudAiProvider, AiProviderModel[]>;
  cloudCredentials: Record<CloudAiProvider, boolean>;
  cloudCredentialsLoading: boolean;
  cloudBusyProvider: CloudAiProvider | null;
  cloudErrors: Partial<Record<CloudAiProvider, string>>;
  connectionState: AiConnectionState;
  error: string | null;
  embeddingIndexStatus: EmbeddingIndexStatus | null;
  embeddingIndexLoading: boolean;
  embeddingIndexBusy: boolean;
  embeddingIndexError: string | null;
  onBaseUrlChange: (value: string) => void;
  onTitleProviderChange: (value: AiProvider) => void;
  onTitleModelChange: (value: string) => void;
  onPolishProviderChange: (value: AiProvider) => void;
  onPolishModelChange: (value: string) => void;
  onOrganizationProviderChange: (value: AiProvider) => void;
  onOrganizationModelChange: (value: string) => void;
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
  title: "标题生成",
  polish: "正文润色",
  organization: "标签整理"
};

function indexedTimeLabel(timestamp: number | null): string {
  if (!timestamp) return "尚未建立";
  return new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  }).format(timestamp);
}

export function AiSettingsDialog({
  onPickModel,
  settings,
  models,
  cloudModels,
  cloudCredentials,
  cloudCredentialsLoading,
  cloudBusyProvider,
  cloudErrors,
  connectionState,
  error,
  embeddingIndexStatus,
  embeddingIndexLoading,
  embeddingIndexBusy,
  embeddingIndexError,
  onBaseUrlChange,
  onTitleProviderChange,
  onTitleModelChange,
  onPolishProviderChange,
  onPolishModelChange,
  onOrganizationProviderChange,
  onOrganizationModelChange,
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
  const taskRows: Array<{
    kind: AiJobKind;
    provider: AiProvider;
    model: string;
    controls: AiGenerationControls;
    onProviderChange: (provider: AiProvider) => void;
    onModelChange: (model: string) => void;
  }> = [
    {
      kind: "title",
      provider: settings.titleProvider,
      model: settings.titleModel,
      controls: settings.titleControls,
      onProviderChange: onTitleProviderChange,
      onModelChange: onTitleModelChange
    },
    {
      kind: "polish",
      provider: settings.polishProvider,
      model: settings.polishModel,
      controls: settings.polishControls,
      onProviderChange: onPolishProviderChange,
      onModelChange: onPolishModelChange
    },
    {
      kind: "organization",
      provider: settings.organizationProvider,
      model: settings.organizationModel,
      controls: settings.organizationControls,
      onProviderChange: onOrganizationProviderChange,
      onModelChange: onOrganizationModelChange
    }
  ];
  // Most people want one model for everything; separate ones are a choice, not a form to fill in.
  const shared = taskRows.every(task => task.provider === taskRows[0].provider && task.model === taskRows[0].model);
  const [separateWanted, setSeparateWanted] = useState(false);
  const separate = separateWanted || !shared;
  const changeControls = (kind: AiJobKind, controls: AiGenerationControls) => {
    for (const row of separate ? taskRows.filter(task => task.kind === kind) : taskRows) onGenerationControlsChange(row.kind, controls);
  };
  const visibleModelRows = separate ? taskRows : taskRows.slice(0, 1);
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
          <button type="button" className="dialog-close" aria-label={embedded ? "返回设置首页" : "关闭 AI 设置"} onClick={onClose}><Icon name={embedded ? "chevronLeft" : "close"} size={18} /></button>
        </header>
        <div className="vault-dialog__body ai-settings-body">
          {notice}
          {error && <div className="ai-inline-error" role="alert">{error}</div>}
          <section className="settings-group" aria-labelledby="task-models-title">
            <h4 id="task-models-title">模型</h4>
            <div className="settings-rows ai-task-model-grid">
              {visibleModelRows.map((task) => {
                const localModels = models.map((model) => ({
                  name: model.name,
                  displayName: null
                } satisfies AiProviderModel));
                const availableModels = curatedTextModels(task.provider === "ollama" ? localModels : cloudModels[task.provider], task.provider);
                const listId = `ai-models-${task.kind}-${task.provider}`;
                const missingCredential = task.provider !== "ollama" && !cloudCredentials[task.provider];
                const controlCapabilities = aiGenerationControlCapabilities(
                  task.provider,
                  task.model
                );
                return (
                  <div className={`ai-task-model-row${separate ? "" : " is-shared"}`} data-task-kind={task.kind} key={task.kind}>
                    {separate && <strong id={`ai-task-${task.kind}`}>{TASK_LABELS[task.kind]}</strong>}
                    <label>
                      <span>提供器</span>
                      <select
                        value={task.provider}
                        onChange={(event) => { for (const row of separate ? [task] : taskRows) row.onProviderChange(event.target.value as AiProvider); }}
                      >
                        {PROVIDERS.map((provider) => (
                          <option key={provider} value={provider}>{PROVIDER_LABELS[provider]}</option>
                        ))}
                      </select>
                    </label>
                    <div className="ai-settings-model-field">
                      <label htmlFor={`ai-default-model-${task.kind}`}>模型</label>
                      <div>
                        <input
                          id={`ai-default-model-${task.kind}`}
                          value={task.model}
                          list={listId}
                          spellCheck={false}
                          onChange={(event) => { for (const row of separate ? [task] : taskRows) row.onModelChange(event.target.value); }}
                          placeholder={missingCredential ? "先在下方保存 API 密钥" : "输入或选择模型 ID"}
                        />
                        {onPickModel && <button type="button" aria-label={`为${TASK_LABELS[task.kind]}选择模型`} aria-haspopup="menu" aria-expanded="false"
                          onClick={event => onPickModel(task.kind, event.currentTarget, !separate)}>
                          选择…
                        </button>}
                      </div>
                      <datalist id={listId}>
                        {availableModels.map((model) => (
                          <option
                            key={model.name}
                            value={model.name}
                            label={model.displayName ?? model.name}
                          />
                        ))}
                      </datalist>
                    </div>
                    {task.provider !== "ollama" && (
                      <details className="ai-generation-controls">
                        <summary>高级控制</summary>
                        {!controlCapabilities.reasoningEffort &&
                          !controlCapabilities.outputVerbosity && (
                          <span>这个模型没有可调的选项。</span>
                        )}
                        {controlCapabilities.reasoningEffort && (
                          <label>
                            <span>推理强度</span>
                            <select
                              value={task.controls.reasoningEffort}
                              onChange={(event) => changeControls(task.kind, {
                                ...task.controls,
                                reasoningEffort: event.target.value as AiGenerationControls["reasoningEffort"]
                              })}
                            >
                              <option value="automatic">自动（提供器默认）</option>
                              <option value="low">低 · 更快</option>
                              <option value="medium">中 · 平衡</option>
                              <option value="high">高 · 更仔细</option>
                            </select>
                          </label>
                        )}
                        {controlCapabilities.outputVerbosity && (
                          <label>
                            <span>输出详略度</span>
                            <select
                              value={task.controls.outputVerbosity}
                              onChange={(event) => changeControls(task.kind, {
                                ...task.controls,
                                outputVerbosity: event.target.value as AiGenerationControls["outputVerbosity"]
                              })}
                            >
                              <option value="automatic">自动</option>
                              <option value="low">简短</option>
                              <option value="medium">普通</option>
                              <option value="high">详细</option>
                            </select>
                          </label>
                        )}
                      </details>
                    )}
                  </div>
                );
              })}
            <ToggleRow label="每项任务分别选模型" checked={separate} onToggle={() => {
              if (separate) {
                // Back to one: the first task's choice stands for all.
                for (const row of taskRows.slice(1)) { row.onProviderChange(taskRows[0].provider); row.onModelChange(taskRows[0].model); }
              }
              setSeparateWanted(!separate);
            }} />
            </div>
          </section>
          <SettingsGroup title="指令">
            {taskRows.map(task => <div className="ai-task-directions" key={task.kind}>
              <strong>{TASK_LABELS[task.kind]}</strong>
                    {task.kind === "polish" && (
                      <label className="ai-setting-field ai-task-full-row">
                        <span>程度</span>
                        <select
                          value={settings.polishStrength}
                          disabled={checking}
                          onChange={(event) => onPolishStrengthChange(event.target.value as PolishStrength)}
                        >
                          {POLISH_STRENGTH_OPTIONS.map((option) => (
                            <option key={option.value} value={option.value}>
                              {option.label} · {option.description}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                    <details className="ai-task-instruction ai-task-full-row">
                      <summary>写给模型的指令{settings.taskInstructions[task.kind] !== AI_PROMPT_SPECS[task.kind].defaultInstruction && " · 已自定义"}</summary>
                      <label className="ai-setting-field ai-polish-prompt-field">
                        <span>
                          指令
                          <small>
                            {settings.taskInstructions[task.kind].length}/
                            {AI_TASK_INSTRUCTION_CHARACTER_LIMIT}
                          </small>
                        </span>
                        <textarea
                          value={settings.taskInstructions[task.kind]}
                          maxLength={AI_TASK_INSTRUCTION_CHARACTER_LIMIT}
                          rows={4}
                          disabled={checking}
                          onChange={(event) => onTaskInstructionChange(task.kind, event.target.value)}
                        />
                      </label>
                      <div className="ai-prompt-actions">
                        <button
                          type="button"
                          disabled={
                            checking ||
                            settings.taskInstructions[task.kind] === AI_PROMPT_SPECS[task.kind].defaultInstruction
                          }
                          onClick={() => onTaskInstructionChange(
                            task.kind,
                            AI_PROMPT_SPECS[task.kind].defaultInstruction
                          )}
                        >
                          恢复默认
                        </button>
                      </div>
                    </details>
                    {task.kind === "polish" && (
                      <details className="ai-task-protected-terms ai-task-full-row" open={Boolean(protectedTermsError) || undefined}>
                        <summary>不许改动的名词 · {protectedTerms.length} 个</summary>
                        <label className="ai-setting-field ai-polish-prompt-field">
                          <span>
                            每行一个，区分大小写
                            <small>{protectedTerms.length}/{PROTECTED_TERM_COUNT_LIMIT}</small>
                          </span>
                          <textarea
                            value={settings.protectedTerms}
                            maxLength={PROTECTED_TERMS_TEXT_LIMIT}
                            rows={5}
                            disabled={checking}
                            aria-invalid={Boolean(protectedTermsError)}
                            onChange={(event) => onProtectedTermsChange(event.target.value)}
                            placeholder={"每行一个，例如：\nThoughtRail\n魔兽世界\n阿尔萨斯"}
                          />
                        </label>
                        <div className={protectedTermsError ? "ai-inline-error" : "ai-setting-help"}>
                          {protectedTermsError ?? "结果里这些词有出入时，整份不采用。"}
                        </div>
                      </details>
                    )}
            </div>)}
          </SettingsGroup>
          <section className="settings-group" aria-labelledby="ollama-provider-title">
            <div className="semantic-index-heading">
              <div>
                <h4 id="ollama-provider-title">本机 Ollama</h4>
              </div>
              <span className={`ai-connection-state is-${connectionState}`}>
                {checking
                  ? "正在检查…"
                  : connectionState === "connected"
                    ? `已连接 · ${models.length} 个模型`
                    : connectionState === "error"
                      ? "连接失败"
                      : "尚未检查"}
              </span>
            </div>
            <div className="ai-provider-section">
            <label className="ai-setting-field">
              <span>服务地址</span>
              <input
                id="ai-interface-ollama"
                value={settings.baseUrl}
                disabled={checking}
                spellCheck={false}
                onChange={(event) => onBaseUrlChange(event.target.value)}
                placeholder="http://127.0.0.1:11434"
              />
            </label>
            <div className="ai-connection-row">
              <button type="button" disabled={checking} onClick={onRefresh}>
                {checking ? "检查中" : "检查连接"}
              </button>
            </div>
            </div>
          </section>
          <section className="settings-group" aria-labelledby="cloud-credentials-title">
            <div className="semantic-index-heading">
              <div>
                <h4 id="cloud-credentials-title" title="密钥存进 Windows 凭据管理器">云端密钥</h4>
              </div>
            </div>
            <div className="ai-provider-section">
            <div className="ai-credential-list">
              {CLOUD_PROVIDERS.map((provider) => {
                const busy = cloudBusyProvider === provider;
                const configured = cloudCredentials[provider];
                return (
                  <div className="ai-credential-row" key={provider}>
                    <div>
                      <strong>{PROVIDER_LABELS[provider]}</strong>
                      <span>{cloudCredentialsLoading ? "正在读取…" : configured ? "已保存" : "未设置"}</span>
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
                      <button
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
                        {busy ? "处理中…" : configured ? "替换" : "保存并检查"}
                      </button>
                      <button
                        type="button"
                        disabled={credentialsBusy || !configured}
                        onClick={() => onRefreshCloudModels(provider)}
                      >
                        刷新模型
                      </button>
                      <button
                        type="button"
                        className="is-danger"
                        disabled={credentialsBusy || !configured}
                        onClick={() => void (async () => {
                          if (!await ask({ title: `移除 ${PROVIDER_LABELS[provider]} 密钥？`, confirm: "移除", danger: true })) return;
                          setCredentialNotice(null);
                          if (await onDeleteCloudCredential(provider)) {
                            setCredentialNotice(`${PROVIDER_LABELS[provider]} 密钥已移除。`);
                          }
                        })()}
                      >
                        移除
                      </button>
                    </div>
                    {cloudErrors[provider] && (
                      <div className="ai-inline-error" role="alert">{cloudErrors[provider]}</div>
                    )}
                  </div>
                );
              })}
            </div>
            <OperationNotice notice={credentialNotice} className="ai-setting-help" />
            <div className="ai-setting-help">
              用云端模型运行任务时，正文会发送给对应的服务商。
            </div>
            </div>
          </section>
          <section className="settings-group" aria-labelledby="semantic-index-title">
            <div className="semantic-index-heading">
              <div>
                <h4 id="semantic-index-title">语义搜索</h4>
              </div>
              <label className="semantic-index-toggle">
                <input
                  type="checkbox"
                  checked={settings.semanticSearchEnabled}
                  disabled={embeddingIndexBusy}
                  onChange={(event) => onSemanticSearchEnabledChange(event.target.checked)}
                />
                搜索时默认使用
              </label>
            </div>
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
            <div className="semantic-index-status">
              <div>
                <span>已建立</span>
                <strong>
                  {embeddingIndexLoading
                    ? "读取中…"
                    : `${embeddingIndexStatus?.indexedDocumentCount ?? 0} / ${embeddingIndexStatus?.totalDocumentCount ?? 0}`}
                </strong>
              </div>
              <div>
                <span>片段 / 维度</span>
                <strong>
                  {embeddingIndexStatus?.chunkCount ?? 0} / {embeddingIndexStatus?.dimensions ?? "—"}
                </strong>
              </div>
              <div>
                <span>上次完成</span>
                <strong>{indexedTimeLabel(embeddingIndexStatus?.lastIndexedAt ?? null)}</strong>
              </div>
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
              {embeddingIndexStatus.nextAttemptAt ? `下次自动尝试：${new Date(embeddingIndexStatus.nextAttemptAt).toLocaleString("zh-CN")}`
                : "自动更新已暂停，修正后手动重建一次即可恢复。"}
            </div>}
            <div className="semantic-index-actions">
              <button type="button" disabled={embeddingIndexLoading || embeddingIndexBusy} onClick={onRefreshEmbeddingIndex}>
                刷新状态
              </button>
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
          </section>
        </div>
      </section>
    </DialogPresentation>
  );
}
