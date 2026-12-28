import type {
  AiBatchPreferences,
  DocxImportReport,
  ExportMarkdownReport,
  ImportItemReport,
  ImportReport,
  TimestampPreservationReport
} from "../types";

import { OperationNotice, type OperationNoticeValue } from "./OperationNotice";
import { AiBatchTaskOptions } from "./AiBatchTaskOptions";
import type { TaskModelMenu } from "./AiModelPicker";
import { Icon } from "./Icon";

interface TransferDialogProps {
  modelMenu?: TaskModelMenu;
  targetFolderName: string;
  folderImportParentName?: string | null;
  allowDuplicates: boolean;
  busy: boolean;
  error: string | null;
  importReport: ImportReport | null;
  docxImportReport: DocxImportReport | null;
  exportReport: ExportMarkdownReport | null;
  exportDocumentTitle: string | null;
  aiImportDocumentCount: number;
  aiImportPromptVisible: boolean;
  aiQueueBusy: boolean;
  aiQueueNotice: OperationNoticeValue | null;
  aiPreferences: AiBatchPreferences;
  onAllowDuplicatesChange: (value: boolean) => void;
  onImportFiles: () => void;
  onImportFolder: () => void;
  onImportDocx: () => void;
  onInsertFileReference?: () => void;
  onExport: () => void;
  onAiPreferencesChange: (preferences: AiBatchPreferences) => void;
  onEnqueueImported: () => void;
  onDeferImported: () => void;
  onClose: () => void;
}

const statusText: Record<ImportItemReport["status"], string> = {
  imported: "已导入",
  duplicate: "重复跳过",
  empty: "空白跳过",
  unsupported: "不支持",
  failed: "失败"
};

function timestampSummary(timestamps: TimestampPreservationReport | null): string | null {
  if (!timestamps) return null;
  if (timestamps.creationTimePreserved && timestamps.modificationTimePreserved) {
    return "创建/修改时间已保留";
  }
  return timestamps.message ?? [
    timestamps.creationTimePreserved ? null : "创建时间未保留",
    timestamps.modificationTimePreserved ? null : "修改时间未保留"
  ].filter(Boolean).join("；");
}

function importItemDetails(item: ImportItemReport): string {
  return [item.encoding, item.message, timestampSummary(item.timestamps)]
    .filter((value): value is string => Boolean(value))
    .join(" · ") || "—";
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

export function TransferDialog({
  modelMenu,
  targetFolderName,
  folderImportParentName = null,
  allowDuplicates,
  busy,
  error,
  importReport,
  docxImportReport,
  exportReport,
  exportDocumentTitle,
  aiImportDocumentCount,
  aiImportPromptVisible,
  aiQueueBusy,
  aiQueueNotice,
  aiPreferences,
  onAllowDuplicatesChange,
  onImportFiles,
  onImportFolder,
  onImportDocx,
  onInsertFileReference,
  onExport,
  onAiPreferencesChange,
  onEnqueueImported,
  onDeferImported,
  onClose
}: TransferDialogProps) {
  const anyAiTaskSelected = aiPreferences.title || aiPreferences.polish || aiPreferences.organization;
  const exportTimeWarning = Boolean(
    exportReport?.timestamps &&
      (!exportReport.timestamps.creationTimePreserved ||
        !exportReport.timestamps.modificationTimePreserved)
  );
  return (
    <div className="dialog-backdrop" role="presentation" onMouseDown={onClose}>
      <section
        className="vault-dialog transfer-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="transfer-dialog-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="vault-dialog__header">
          <div>
            <span className="vault-dialog__eyebrow">导入不会改动原文件</span>
            <h2 id="transfer-dialog-title">导入与导出</h2>
          </div>
          <button type="button" className="dialog-close" aria-label="关闭导入与导出" onClick={onClose}><Icon name="close" size={18} /></button>
        </header>

        <div className="transfer-destination">
          <span><Icon name="folder" size={16} />导入到 <strong>{targetFolderName}</strong></span>
          <label className="transfer-duplicate-option">
            <input
              type="checkbox"
              checked={allowDuplicates}
              disabled={busy}
              onChange={(event) => onAllowDuplicatesChange(event.target.checked)}
            />
            导入时允许重复内容
          </label>
        </div>
        <div className="transfer-section">
          <div className="transfer-section__heading">
            <div>
              <strong>导入 TXT / Markdown</strong>
              <span>编码自动识别，单个文件不超过 16 MB。</span>
            </div>
          </div>
          <div className="transfer-actions">
            <button type="button" className="primary-dialog-action" disabled={busy} onClick={onImportFiles}>
              选择文件…
            </button>
            <button type="button" className="secondary-dialog-action" disabled={busy} onClick={onImportFolder}>
              导入文件夹…
            </button>
          </div>
          <p>
            导入文件夹会保留子目录，所选文件夹{folderImportParentName ? `建在“${folderImportParentName}”内` : "建在目录最外层"}。原有的创建和修改时间会一并带入。
          </p>
        </div>

        <div className="transfer-section">
          <div className="transfer-section__heading">
            <div>
              <strong>导入 Word</strong>
              <span>取出正文和标题层级；字体、页眉页脚和内嵌图片不会带入。</span>
            </div>
          </div>
          <div className="transfer-actions">
            <button type="button" className="secondary-dialog-action" disabled={busy} onClick={onImportDocx}>
              选择 DOCX 文件…
            </button>
          </div>
        </div>

        <div className="transfer-section">
          <div className="transfer-section__heading">
            <div>
              <strong>导出 Markdown</strong>
              <span>{exportDocumentTitle ?? "当前没有可导出的文档"}</span>
            </div>
          </div>
          <div className="transfer-actions">
            <button
              type="button"
              className="secondary-dialog-action"
              disabled={busy || !exportDocumentTitle}
              onClick={onExport}
            >
              导出当前文档…
            </button>
          </div>
          {exportReport && !exportReport.cancelled && (
            <div className={`transfer-result ${exportTimeWarning ? "has-warning" : "is-success"}`}>
              已导出 {formatBytes(exportReport.sizeBytes)}
              {exportReport.assetCount > 0 && ` · ${exportReport.assetCount} 个资源已复制`}
              {(exportReport.externalFileCount ?? 0) > 0 && ` · ${exportReport.externalFileCount} 个文件仅保留外部原路径，未复制原文件`}
              {timestampSummary(exportReport.timestamps) && ` · ${timestampSummary(exportReport.timestamps)}`}
              {exportReport.compatibilityNotes?.map(note => <span key={note}> · {note}</span>)}
              {` · ${exportReport.path}`}
            </div>
          )}
        </div>

        {onInsertFileReference && <div className="transfer-section">
          <div className="transfer-section__heading"><strong>插入文件引用</strong></div>
          <p>在光标处放一张文件卡片，点开用 Windows 默认程序打开。不超过快照上限的文件在库内留一份副本，更大的只链接原文件。</p>
          <button type="button" className="secondary-dialog-action" disabled={busy || !exportDocumentTitle} onClick={onInsertFileReference}>插入文件引用…</button>
        </div>}

        {busy && <div className="dialog-message">正在处理，请稍候…</div>}
        {error && <div className="dialog-message is-error">{error}</div>}

        {importReport && !importReport.cancelled && (
          <div className="transfer-report">
            <div className="transfer-summary">
              <strong>导入报告</strong>
              <span>已导入 {importReport.importedCount}</span>
              <span>重复 {importReport.duplicateCount}</span>
              <span>空白 {importReport.emptyCount}</span>
              {importReport.unsupportedCount > 0 && <span>不支持 {importReport.unsupportedCount}</span>}
              <span>失败 {importReport.failedCount}</span>
              {importReport.createdFolders.length > 0 && (
                <span>已保留 {importReport.createdFolders.length} 个文件夹</span>
              )}
              {importReport.batchId && <span>批次 {importReport.batchId.slice(0, 8)}</span>}
              {importReport.aggregateFolderName && (
                <span>
                  总集：{importReport.aggregateFolderName}
                  {importReport.batchReused ? " · 已继续最近批次" : ""}
                </span>
              )}
              <span>{formatBytes(importReport.totalBytes)}</span>
              <span>{importReport.elapsedMs} ms</span>
            </div>
            {importReport.aggregateError && (
              <div className="dialog-message is-error">
                文档已导入，但未能加入总集：{importReport.aggregateError}
              </div>
            )}
            <div className="transfer-items" role="list" aria-label="导入明细">
              {importReport.items.map((item) => (
                <div className={`transfer-item is-${item.status}`} role="listitem" key={`${item.sourcePath}:${item.documentId ?? item.status}`}>
                  <span>{statusText[item.status]}</span>
                  <strong title={item.sourcePath}>{item.relativePath ?? item.fileName}</strong>
                  <small title={importItemDetails(item)}>{importItemDetails(item)}</small>
                </div>
              ))}
            </div>
          </div>
        )}

        {docxImportReport && !docxImportReport.cancelled && (
          <div className="transfer-report">
            <div className="transfer-summary">
              <strong>DOCX 迁移报告</strong>
              <span>已迁移 {docxImportReport.importedCount}</span>
              <span>重复 {docxImportReport.duplicateCount}</span>
              <span>空白 {docxImportReport.emptyCount}</span>
              <span>失败 {docxImportReport.failedCount}</span>
              <span>{docxImportReport.totalCharacters.toLocaleString()} 字符</span>
              <span>{docxImportReport.totalParagraphs.toLocaleString()} 段</span>
              <span>{docxImportReport.totalHeadings.toLocaleString()} 个标题</span>
              {docxImportReport.ignoredImageCount > 0 && (
                <span>{docxImportReport.ignoredImageCount} 张图片未导入</span>
              )}
              {docxImportReport.batchId && <span>批次 {docxImportReport.batchId.slice(0, 8)}</span>}
              {docxImportReport.aggregateFolderName && (
                <span>
                  总集：{docxImportReport.aggregateFolderName}
                  {docxImportReport.batchReused ? " · 已继续最近批次" : ""}
                </span>
              )}
              <span>{formatBytes(docxImportReport.totalBytes)}</span>
              <span>{docxImportReport.elapsedMs} ms</span>
            </div>
            {docxImportReport.aggregateError && (
              <div className="dialog-message is-error">
                文档已迁移，但未能加入总集：{docxImportReport.aggregateError}
              </div>
            )}
            <div className="transfer-items" role="list" aria-label="DOCX 迁移明细">
              {docxImportReport.items.map((item) => (
                <div className={`transfer-item is-${item.status}`} role="listitem" key={`${item.sourcePath}:${item.documentId ?? item.status}`}>
                  <span>{statusText[item.status]}</span>
                  <strong title={item.sourcePath}>{item.fileName}</strong>
                  <small
                    title={
                      [item.message, timestampSummary(item.timestamps)]
                        .filter(Boolean)
                        .join(" · ") || undefined
                    }
                  >
                    {item.characterCount.toLocaleString()} 字符 · {item.paragraphCount.toLocaleString()} 段 · {item.headingCount} 标题
                    {item.message ? ` · ${item.message}` : ""}
                    {timestampSummary(item.timestamps) ? ` · ${timestampSummary(item.timestamps)}` : ""}
                  </small>
                </div>
              ))}
            </div>
          </div>
        )}

        {aiImportPromptVisible && aiImportDocumentCount > 0 && (
          <section className="transfer-ai-prompt" aria-labelledby="transfer-ai-prompt-title">
            <div>
              <span className="vault-dialog__eyebrow">可选 · 不会自动批准结果</span>
              <strong id="transfer-ai-prompt-title">处理刚导入的 {aiImportDocumentCount} 篇文档？</strong>
            </div>
            <AiBatchTaskOptions preferences={aiPreferences} onChange={onAiPreferencesChange}
              menu={modelMenu} disabled={aiQueueBusy} importing />
            <div className="ai-queue-mode-options" role="radiogroup" aria-label="导入后 AI 队列执行方式">
              <label>
                <input
                  type="radio"
                  name="import-ai-execution-mode"
                  checked={aiPreferences.executionMode === "review_gated"}
                  disabled={aiQueueBusy}
                  onChange={() => onAiPreferencesChange({ ...aiPreferences, executionMode: "review_gated" })}
                />
                <span>
                  <strong>逐步确认（推荐）</strong>
                  <small>每篇按润色 → 标题 → 标签依次确认，避免候选互相失效。</small>
                </span>
              </label>
              <label>
                <input
                  type="radio"
                  name="import-ai-execution-mode"
                  checked={aiPreferences.executionMode === "continuous"}
                  disabled={aiQueueBusy}
                  onChange={() => onAiPreferencesChange({ ...aiPreferences, executionMode: "continuous" })}
                />
                <span>
                  <strong>连续生成</strong>
                  <small>不等待确认，先生成全部候选。</small>
                </span>
              </label>
            </div>
            <div className="transfer-actions">
              <button
                type="button"
                className="primary-dialog-action"
                disabled={aiQueueBusy || !anyAiTaskSelected}
                onClick={onEnqueueImported}
              >
                加入 AI 队列
              </button>
              <button
                type="button"
                className="secondary-dialog-action"
                disabled={aiQueueBusy}
                onClick={onDeferImported}
              >
                稍后处理
              </button>
            </div>
            <p>两种方式都只会逐个调用模型；标题、标签和润色结果仍分别等待人工确认。</p>
          </section>
        )}

        <OperationNotice notice={aiQueueNotice} />

        <footer className="vault-dialog__footer">
          导入会新建文档，不改动原文件；中途取消什么都不会变。
        </footer>
      </section>
    </div>
  );
}
