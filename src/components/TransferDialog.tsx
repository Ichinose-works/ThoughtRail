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
  /** Every folder that can take the import, in directory order; a folder import becomes a subfolder there. */
  destinations: { id: string; name: string; depth: number }[];
  destinationId: string;
  onDestinationChange: (id: string) => void;
  allowDuplicates: boolean;
  busy: boolean;
  error: string | null;
  importReport: ImportReport | null;
  docxImportReport: DocxImportReport | null;
  aiImportDocumentCount: number;
  aiImportPromptVisible: boolean;
  aiQueueBusy: boolean;
  aiQueueNotice: OperationNoticeValue | null;
  aiPreferences: AiBatchPreferences;
  onAllowDuplicatesChange: (value: boolean) => void;
  onImportFiles: () => void;
  onImportFolder: () => void;
  onImportDocx: () => void;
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

/** One line for the toast after an export; losses first, since they need action. */
export function exportSummary(report: ExportMarkdownReport): string {
  return [
    `已导出到 ${report.path}`,
    (report.externalFileCount ?? 0) > 0 && `${report.externalFileCount} 个外部文件只保留了路径`,
    ...(report.compatibilityNotes ?? []),
    report.timestamps && !(report.timestamps.creationTimePreserved && report.timestamps.modificationTimePreserved) && timestampSummary(report.timestamps)
  ].filter(Boolean).join(" · ");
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
  destinations,
  destinationId,
  onDestinationChange,
  allowDuplicates,
  busy,
  error,
  importReport,
  docxImportReport,
  aiImportDocumentCount,
  aiImportPromptVisible,
  aiQueueBusy,
  aiQueueNotice,
  aiPreferences,
  onAllowDuplicatesChange,
  onImportFiles,
  onImportFolder,
  onImportDocx,
  onAiPreferencesChange,
  onEnqueueImported,
  onDeferImported,
  onClose
}: TransferDialogProps) {
  const anyAiTaskSelected = aiPreferences.title || aiPreferences.polish || aiPreferences.organization;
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
            <h2 id="transfer-dialog-title">导入</h2>
          </div>
          <button type="button" className="dialog-close" aria-label="关闭导入" onClick={onClose}><Icon name="close" size={18} /></button>
        </header>

        <div className="import-sources">
          {([["page", "文本文件", "TXT、Markdown", onImportFiles],
            ["folder", "文件夹", "连同子目录", onImportFolder],
            ["page", "Word 文档", "只取文字和标题", onImportDocx]] as const).map(([icon, name, detail, run]) =>
            <button type="button" key={name} disabled={busy} onClick={run}><Icon name={icon} size={20} /><strong>{name}</strong><span>{detail}</span><Icon name="chevronRight" size={14} /></button>)}
        </div>
        <div className="transfer-destination">
          <label><span>导入到</span><select value={destinationId} disabled={busy} onChange={event => onDestinationChange(event.target.value)}>
            {destinations.map(folder => <option key={folder.id} value={folder.id}>{"\u3000".repeat(folder.depth)}{folder.name}</option>)}
          </select></label>
          <label className="transfer-duplicate-option">
            <input
              type="checkbox"
              checked={allowDuplicates}
              disabled={busy}
              onChange={(event) => onAllowDuplicatesChange(event.target.checked)}
            />
            已有的也再导入一份
          </label>
        </div>

        {busy && <div className="dialog-message">正在导入…</div>}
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
                  <strong>逐步确认</strong>
                  <small>一篇一篇来，润色、标题、标签依次确认</small>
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
                  <small>先全部生成，再一起看</small>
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
          </section>
        )}

        <OperationNotice notice={aiQueueNotice} />

      </section>
    </div>
  );
}
