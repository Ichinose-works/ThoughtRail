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
import { Icon } from "./Icon";

interface AiSettingsDialogProps {
  onPickModel?: (kind: AiJobKind, anchor: HTMLElement) => void;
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
            <span className="vault-dialog__eyebrow">每项任务可以用不同的提供器和模型，本机与云端可以混用</span>
            <h2 id="ai-settings-title">AI 与提示词</h2>
          </div>
          <button type="button" className="dialog-close" aria-label={embedded ? "返回设置首页" : "关闭 AI 设置"} onClick={onClose}><Icon name={embedded ? "chevronLeft" : "close"} size={18} /></button>
        </header>
        <div className="vault-dialog__body ai-settings-body">
          {notice}
          {error && <div className="ai-inline-error" role="alert">{error}</div>}
          <section className="settings-group" aria-labelledby="task-models-title">
            <h4 id="task-models-title">任务与模型</h4>
            <div className="settings-rows ai-task-model-grid">
              {taskRows.map((task) => {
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
                  <div className="ai-task-model-row" data-task-kind={task.kind} key={task.kind}>
                    <strong id={`ai-task-${task.kind}`}>{TASK_LABELS[task.kind]}</strong>
                    <label>
                      <span>提供器</span>
                      <select
                        value={task.provider}
                        onChange={(event) => task.onProviderChange(event.target.value as AiProvider)}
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
                          onChange={(event) => task.onModelChange(event.target.value)}
                          placeholder={missingCredential ? "先在下方保存 API 密钥" : "输入或选择模型 ID"}
                        />
                        {onPickModel && <button type="button" aria-label={`为${TASK_LABELS[task.kind]}选择模型`} aria-haspopup="menu" aria-expanded="false"
                          onClick={event => onPickModel(task.kind, event.currentTarget)}>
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
                          <span>当前模型没有已确认可稳定使用的额外控制，继续采用提供器默认值。</span>
                        )}
                        {controlCapabilities.reasoningEffort && (
                          <label>
                            <span>推理强度</span>
                            <select
                              value={task.controls.reasoningEffort}
                              onChange={(event) => onGenerationControlsChange(task.kind, {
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
                              onChange={(event) => onGenerationControlsChange(task.kind, {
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
                        {(controlCapabilities.reasoningEffort || controlCapabilities.outputVerbosity) && (
                          <span>仅影响新任务；加入队列后会保存本次设置快照。</span>
                        )}
                      </details>
                    )}
                    {task.kind === "polish" && (
                      <label className="ai-setting-field ai-task-full-row">
                        <span>润色程度</span>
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
                      <summary>任务指令{settings.taskInstructions[task.kind] !== AI_PROMPT_SPECS[task.kind].defaultInstruction && " · 已自定义"}</summary>
                      <label className="ai-setting-field ai-polish-prompt-field">
                        <span>
                          自定义任务指令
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
                        <span className="ai-setting-help">
                          输出格式由应用固定。已经排队的任务沿用当时的指令。
                        </span>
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
                        <summary>受保护的专有名词 · {protectedTerms.length} 个</summary>
                        <label className="ai-setting-field ai-polish-prompt-field">
                          <span>
                            受保护专有名词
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
                          {protectedTermsError ?? `每行一个，区分大小写；最多 ${PROTECTED_TERM_COUNT_LIMIT} 项、每项最多 ${PROTECTED_TERM_CHARACTER_LIMIT} 字。词表只留在本机，模型返回后若有增删或改名，整份候选会被拒绝。`}
                        </div>
                      </details>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
          <section className="settings-group" aria-labelledby="ollama-provider-title">
            <div className="semantic-index-heading">
              <div>
                <h4 id="ollama-provider-title">本机 Ollama</h4>
                <span>正文只在本机处理；语义检索始终使用这里的向量模型。</span>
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
              <span className="ai-setting-help">只接受你填写的 Ollama 根地址。</span>
              <button type="button" disabled={checking} onClick={onRefresh}>
                {checking ? "检查中" : "检查连接"}
              </button>
            </div>
            </div>
          </section>
          <section className="settings-group" aria-labelledby="cloud-credentials-title">
            <div className="semantic-index-heading">
              <div>
                <h4 id="cloud-credentials-title">云端 API 密钥</h4>
                <span>密钥写入 Windows 凭据管理器；保存后输入框立即清空，前端不能读取原值。</span>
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
                      <span>{cloudCredentialsLoading ? "正在读取…" : configured ? "已安全保存" : "尚未保存"}</span>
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
                            setCredentialNotice(`${PROVIDER_LABELS[provider]} 密钥已安全保存；可从已读取列表选择模型，也可直接输入官方模型 ID。`);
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
                          if (!window.confirm(`从 Windows 凭据管理器移除 ${PROVIDER_LABELS[provider]} 密钥？`)) return;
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
              选择云端提供器并主动运行任务时，相应正文会发送给该提供器；自动保存、关键词搜索和本地向量检索不会外发正文。
            </div>
            </div>
          </section>
          <section className="settings-group" aria-labelledby="semantic-index-title">
            <div className="semantic-index-heading">
              <div>
                <h4 id="semantic-index-title">本地语义检索</h4>
                <span>可关闭、可删除重建的缓存；正文不存放在索引里作为唯一副本。</span>
              </div>
              <label className="semantic-index-toggle">
                <input
                  type="checkbox"
                  checked={settings.semanticSearchEnabled}
                  disabled={embeddingIndexBusy}
                  onChange={(event) => onSemanticSearchEnabledChange(event.target.checked)}
                />
                默认启用混合检索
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
            <div className="ai-setting-help">
              显示接口返回的全部模型，也可手工填写 ID。向量任务需要提供器支持 embedding；接口不支持时会报告错误，不影响关键词搜索。
            </div>
            <div className="ai-setting-help">
              {automaticEmbeddingMaintenanceAvailable
                ? "启动时检查；保存后停止修改约一分钟，合并更新变化的文档。连接失败会有限重试，关键词搜索和有效旧索引仍可使用。"
                : "当前为远程 Ollama 地址，不会自动发送正文；需要时请在此手动重建索引。"}
            </div>
            <div className="semantic-index-status">
              <div>
                <span>当前模型有效文档</span>
                <strong>
                  {embeddingIndexLoading
                    ? "读取中…"
                    : `${embeddingIndexStatus?.indexedDocumentCount ?? 0} / ${embeddingIndexStatus?.totalDocumentCount ?? 0}`}
                </strong>
              </div>
              <div>
                <span>有效片段 / 维度</span>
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
                {embeddingIndexStatus?.outdatedDocumentCount} 篇尚未建立或已经因标题、正文、类型、系列、标签变化而失效，可重新构建。
              </div>
            )}
            {(embeddingIndexBusy || embeddingIndexStatus?.maintenanceState === "updating") && (
              <div className="ai-setting-help" role="status">
                索引更新中；旧索引与关键词搜索仍可使用。
              </div>
            )}
            {Boolean(embeddingIndexStatus?.storedChunkCount) &&
              settings.embeddingModel &&
              !embeddingIndexStatus?.storedModels.includes(settings.embeddingModel) && (
                <div className="ai-setting-help">
                  现有缓存由 {embeddingIndexStatus?.storedModels.join("、")} 生成；切换模型后必须重建。
                </div>
              )}
            {embeddingIndexError && <div className="ai-inline-error" role="alert">{embeddingIndexError}</div>}
            {!embeddingIndexError &&
              embeddingIndexStatus?.maintenanceState === "failed" &&
              embeddingIndexStatus.lastMaintenanceError && (
                <div className="ai-inline-error" role="alert">
                  自动更新失败：{embeddingIndexStatus.lastMaintenanceError}；仍有效的旧索引继续可用。
                </div>
              )}
            {embeddingIndexStatus?.maintenanceState === "failed" && <div className="ai-setting-help">
              {embeddingIndexStatus.nextAttemptAt ? `下次自动尝试：${new Date(embeddingIndexStatus.nextAttemptAt).toLocaleString("zh-CN")}；持续失败时每五分钟再试。`
                : "自动更新已暂停；请修正上述配置问题，或明确执行手动重建后恢复。"}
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
          <p className="settings-note">设置只保存在这台电脑，云端密钥存于 Windows 凭据管理器。AI 不可用时，写作、保存和关键词搜索照常使用。</p>
        </div>
      </section>
    </DialogPresentation>
  );
}
