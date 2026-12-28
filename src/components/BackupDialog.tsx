import type { ReactNode } from "react";
import type {
  BackupRecord,
  ExportMarkdownScopeReport,
  RestoreDrillResult
} from "../types";
import { DialogPresentation } from "./DialogPresentation";
import { SettingsGroup } from "./SettingsRows";
import { ResourceMaintenanceSettings } from "./ResourceMaintenanceSettings";
import { Icon } from "./Icon";

interface BackupDialogProps {
  backups: BackupRecord[];
  loading: boolean;
  creating: boolean;
  verifyingId: string | null;
  warning: string | null;
  error: string | null;
  lastDrill: RestoreDrillResult | null;
  libraryExportBusy: boolean;
  libraryExportReport: ExportMarkdownScopeReport | null;
  libraryExportError: string | null;
  onClose: () => void;
  onCreate: () => void;
  onVerify: (backupId: string) => void;
  onOpenDirectory: () => void;
  onExportLibrary: () => void;
  libraryId?: string;
  embedded?: boolean;
  /** Reminders that concern this section. */
  notice?: ReactNode;
}

function kindLabel(kind: BackupRecord["kind"]): string {
  switch (kind) {
    case "daily":
      return "每日自动";
    case "weekly":
      return "每周保留";
    case "manual":
      return "手动";
    case "migration":
      return "升级前保护";
  }
}

function backupTime(timestamp: number): string {
  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit"
  }).format(timestamp);
}

function sizeLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function BackupDialog({
  backups,
  loading,
  creating,
  verifyingId,
  warning,
  error,
  lastDrill,
  libraryExportBusy,
  libraryExportReport,
  libraryExportError,
  onClose,
  onCreate,
  onVerify,
  onOpenDirectory,
  onExportLibrary,
  libraryId, embedded = false, notice
}: BackupDialogProps) {
  return (
    <DialogPresentation embedded={embedded} onClose={onClose}>
      <section
        className={`vault-dialog backup-dialog${embedded ? " settings-embedded-dialog" : ""}`}
        role={embedded ? "region" : "dialog"}
        aria-modal={embedded ? undefined : "true"}
        aria-labelledby="backup-dialog-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="vault-dialog__header">
          <div>
            <span className="vault-dialog__eyebrow">整库副本，用于出错后找回</span>
            <h2 id="backup-dialog-title">数据库备份</h2>
          </div>
          <button type="button" className="dialog-close" aria-label={embedded ? "返回设置首页" : "关闭数据库备份"} onClick={onClose}><Icon name={embedded ? "chevronLeft" : "close"} size={18} /></button>
        </header>
        <div className="vault-dialog__body backup-dialog__body">
          {notice}
          <SettingsGroup title="备份">
            <div className="backup-dialog__actions">
              <div className="backup-dialog__latest">
                <strong>{loading ? "正在检查今日备份…" : backups.length ? `最近备份：${backupTime(Math.max(...backups.map(item => item.createdAt)))}` : "尚无可用备份"}</strong>
                <span>自动保留 14 个每日备份和 8 个每周备份；手动备份不自动删除。</span>
              </div>
              <button type="button" className="primary-dialog-action" disabled={creating} onClick={onCreate}>
                {creating ? "正在备份…" : "立即备份"}
              </button>
              <button type="button" className="secondary-dialog-action" onClick={onOpenDirectory}>打开备份位置</button>
            </div>
            {backups.length > 0 && <div className="backup-list">
              {!loading && backups.map((backup) => (
                <article className="backup-row" key={backup.id}>
                  <div className="backup-row__kind">{kindLabel(backup.kind)}</div>
                  <div className="backup-row__details" title={`库格式 ${backup.schemaVersion} · SHA-256 ${backup.databaseSha256}`}>
                    <strong>{backupTime(backup.createdAt)}</strong>
                    <span>
                      {backup.documentCount.toLocaleString()} 篇
                      {backup.assetCount > 0 && ` · ${backup.assetCount.toLocaleString()} 个资源`}
                      {` · ${sizeLabel(backup.sizeBytes + backup.assetSizeBytes)}`}
                    </span>
                    {Boolean(backup.missingAssets?.length) && <details className="backup-alert">
                      <summary>不完整备份：{backup.missingAssets?.length} 项资源未备份</summary>
                      <ul>{backup.missingAssets?.map((item) => <li key={item.relativePath}>{item.relativePath}：{item.reason}</li>)}</ul>
                    </details>}
                  </div>
                  <button
                    type="button"
                    disabled={verifyingId === backup.id}
                    onClick={() => onVerify(backup.id)}
                  >
                    {verifyingId === backup.id ? "正在演练…" : "验证恢复"}
                  </button>
                </article>
              ))}
            </div>}
          </SettingsGroup>
          {(warning || error) && (
            <div className="backup-alert" role="status">
              {error ?? `自动备份提醒：${warning}`}
            </div>
          )}
          {lastDrill && (
            <div className={`backup-drill-result${lastDrill.valid && lastDrill.complete !== false ? " is-valid" : " is-invalid"}`}>
              <strong>{lastDrill.valid ? lastDrill.complete === false ? "不完整备份：数据库可恢复" : "恢复演练通过" : "恢复演练失败"}</strong>
              <span>{lastDrill.message}</span>
              {lastDrill.valid && (
                <span>{lastDrill.documentCount?.toLocaleString()} 篇文档 · schema {lastDrill.schemaVersion}</span>
              )}
            </div>
          )}
          <SettingsGroup title="可阅读的副本">
            <section className="backup-readable-export" aria-labelledby="readable-export-title">
              <div>
                <strong id="readable-export-title">导出整个想法库</strong>
                <span>生成可直接阅读和迁移的 Markdown；只按普通文件夹结构导出，每篇文档仅出现一次。</span>
              </div>
              <button
                type="button"
                className="secondary-dialog-action"
                disabled={libraryExportBusy}
                onClick={onExportLibrary}
              >
                {libraryExportBusy ? "正在导出…" : "选择位置并导出"}
              </button>
              {(libraryExportError || libraryExportReport) && (
                <p className={libraryExportError ? "is-error" : undefined} role="status">
                  {libraryExportError ?? (
                    `已导出 ${libraryExportReport?.exportedCount}/${libraryExportReport?.selectedCount} 篇到 ${libraryExportReport?.rootDirectory}`
                  )}
                  {!libraryExportError && libraryExportReport && libraryExportReport.failedCount > 0 && (
                    `；${libraryExportReport.failedCount} 篇失败，请检查导出报告。`
                  )}
                  {!libraryExportError && libraryExportReport?.items.some(item => item.status === "exported" && item.message) &&
                    "；部分文件仅保留外部原路径，未携带原文件；详情见导出报告。"}
                </p>
              )}
            </section>
          </SettingsGroup>
          <SettingsGroup title="文件快照">
            <ResourceMaintenanceSettings libraryId={libraryId} />
          </SettingsGroup>
        </div>
        <footer className="vault-dialog__footer">
          “验证恢复”只在内存隔离库中读取备份，不会覆盖当前想法库；Markdown 导出不能替代数据库灾难恢复备份。
        </footer>
      </section>
    </DialogPresentation>
  );
}
