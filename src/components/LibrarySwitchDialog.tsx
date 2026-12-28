import { useEffect } from "react";
import {
  displayLibraryPath,
  canRelocateLibrary,
  isLibraryReadyToOpen,
  KNOWN_LIBRARY_STATUS_LABELS,
  type LibraryCreationTargetView,
  type KnownLibraryView
} from "../services/libraries";
import type { WindowLibraryContext } from "../services/windowing";
import { DialogPresentation } from "./DialogPresentation";
import { Icon } from "./Icon";

interface LibrarySwitchDialogProps {
  currentContext: WindowLibraryContext;
  libraries: KnownLibraryView[];
  loading: boolean;
  busy: boolean;
  operation: "switch" | "create" | null;
  error: string | null;
  shortcut: string;
  creationTarget: LibraryCreationTargetView | null;
  creationName: string;
  creationNameError: string | null;
  choosingCreationDirectory: boolean;
  onRefresh: () => void;
  onChooseDirectory: () => void;
  onChooseCreationDirectory: () => void;
  onCreationNameChange: (name: string) => void;
  onConfirmCreation: () => void;
  onCancelCreation: () => void;
  onSwitchExistingCreationTarget: (library: KnownLibraryView) => void;
  onSwitch: (library: KnownLibraryView) => void;
  onRelocate?: (library: KnownLibraryView) => void;
  onClose: () => void;
}

function samePath(left: string, right: string): boolean {
  return left.localeCompare(right, undefined, { sensitivity: "accent" }) === 0;
}

function lastOpenedLabel(value: number | null): string {
  if (value === null) return "尚无成功打开时间";
  return `上次打开 ${new Date(value).toLocaleString()}`;
}

export function LibrarySwitchDialog({
  currentContext,
  libraries,
  loading,
  busy,
  operation,
  error,
  shortcut,
  creationTarget,
  creationName,
  creationNameError,
  choosingCreationDirectory,
  onRefresh,
  onChooseDirectory,
  onChooseCreationDirectory,
  onCreationNameChange,
  onConfirmCreation,
  onCancelCreation,
  onSwitchExistingCreationTarget,
  onSwitch,
  onRelocate,
  onClose
}: LibrarySwitchDialogProps) {
  const close = () => {
    if (!busy) onClose();
  };

  useEffect(() => {
    if (busy) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      if (creationTarget) onCancelCreation();
      else onClose();
    };
    window.addEventListener("keydown", closeOnEscape, true);
    return () => window.removeEventListener("keydown", closeOnEscape, true);
  }, [busy, creationTarget, onCancelCreation, onClose]);

  return (
    <DialogPresentation onClose={close}>
      <section
        className="vault-dialog library-switch-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="library-switch-title"
        aria-busy={busy}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="vault-dialog__header">
          <div>
            <span className="vault-dialog__eyebrow">当前窗口 · {shortcut}</span>
            <h2 id="library-switch-title">切换想法库</h2>
          </div>
          <button
            type="button"
            className="dialog-close"
            aria-label="关闭想法库选择器"
            disabled={busy}
            onClick={close}
          >
            <Icon name="close" size={16} />
          </button>
        </header>

        <div className="vault-dialog__body library-switch-dialog__body">
          <p className="library-switch-dialog__intro">
            切换只影响当前窗口。ThoughtRail 会先保存正文并安全收束本窗口的 AI 任务；任一步失败都保持当前库打开。
          </p>

          <section className="library-switch-current" aria-label="当前想法库">
            <span>当前想法库</span>
            <strong>{currentContext.libraryName}</strong>
            <small title={displayLibraryPath(currentContext.libraryPath)}>
              {displayLibraryPath(currentContext.libraryPath)}
            </small>
          </section>

          {error && <p className="library-switch-error" role="alert">{error}</p>}
          {busy && (
            <p className="library-switch-busy" role="status">
              {operation === "create"
                ? "正在保存当前库并创建新库，请稍候…"
                : "正在保存当前库并验证目标库，请稍候…"}
            </p>
          )}

          {creationTarget?.status === "empty" && (
            <form
              className="library-switch-create"
              aria-label="确认新建想法库"
              onSubmit={(event) => {
                event.preventDefault();
                onConfirmCreation();
              }}
            >
              <div>
                <strong>新建想法库</strong>
                <small>仅在确认后写入所选空文件夹；当前库会先完成安全保存。</small>
              </div>
              <label>
                <span>库名</span>
                <input
                  value={creationName}
                  maxLength={80}
                  autoFocus
                  disabled={busy}
                  aria-invalid={Boolean(creationNameError)}
                  onChange={(event) => onCreationNameChange(event.target.value)}
                />
              </label>
              <div className="library-switch-create__path">
                <span>目标路径</span>
                <small title={displayLibraryPath(creationTarget.path)}>
                  {displayLibraryPath(creationTarget.path)}
                </small>
              </div>
              {creationNameError && (
                <p className="library-switch-create__error" role="alert">{creationNameError}</p>
              )}
              <div className="library-switch-create__actions">
                <button type="button" disabled={busy} onClick={onCancelCreation}>取消新建</button>
                <button
                  type="submit"
                  className="is-primary"
                  disabled={busy || Boolean(creationNameError) || !creationName.trim()}
                >
                  创建并切换
                </button>
              </div>
            </form>
          )}

          {creationTarget?.status === "existingLibrary" && creationTarget.existingLibrary && (
            <section className="library-switch-existing-target" aria-label="所选文件夹已有想法库">
              <div>
                <strong>这是已有想法库</strong>
                <span>不会覆盖或重新创建；可以改为安全切换到该库。</span>
                <small title={displayLibraryPath(creationTarget.path)}>
                  {displayLibraryPath(creationTarget.path)}
                </small>
              </div>
              <div>
                <button type="button" disabled={busy} onClick={onCancelCreation}>返回</button>
                <button
                  type="button"
                  className="is-primary"
                  disabled={busy}
                  onClick={() => onSwitchExistingCreationTarget(creationTarget.existingLibrary!)}
                >
                  切换到此库
                </button>
              </div>
            </section>
          )}

          <div className="library-switch-list" aria-label="最近想法库">
            <div className="library-switch-list__heading">
              <strong>最近使用</strong>
              <button type="button" disabled={busy || loading} onClick={onRefresh}>
                {loading ? "正在检查…" : "刷新"}
              </button>
            </div>
            {!loading && libraries.length === 0 && (
              <p className="library-switch-empty">还没有其他可用的最近库。</p>
            )}
            {libraries.map((library) => {
              const current = library.libraryId === currentContext.libraryId &&
                samePath(library.path, currentContext.libraryPath);
              const ready = isLibraryReadyToOpen(library);
              return (
                <div key={`${library.libraryId ?? "unknown"}-${library.path}`}>
                <button
                  type="button"
                  className={`library-switch-row${current ? " is-current" : ""}`}
                  key={`${library.libraryId ?? "unknown"}-${library.path}`}
                  disabled={busy || current || !ready}
                  title={library.error ?? library.path}
                  onClick={() => onSwitch(library)}
                >
                  <span className="library-switch-row__identity">
                    <strong>{library.name ?? "未知想法库"}</strong>
                    <small>{displayLibraryPath(library.path)}</small>
                    <small>{lastOpenedLabel(library.lastOpenedAt)}</small>
                  </span>
                  <span className={`library-switch-row__status${ready ? " is-ready" : ""}`}>
                    {current ? "当前" : KNOWN_LIBRARY_STATUS_LABELS[library.status]}
                  </span>
                </button>
                {onRelocate && canRelocateLibrary(library) && <button type="button" className="library-relocate-action" disabled={busy || loading}
                  onClick={() => onRelocate(library)}>重新定位「{library.name ?? "该想法库"}」…</button>}
                </div>
              );
            })}
          </div>
        </div>

        <footer className="vault-dialog__actions library-switch-dialog__actions">
          <button type="button" disabled={busy} onClick={onChooseDirectory}>
            选择其他已有库…
          </button>
          <button
            type="button"
            disabled={busy || choosingCreationDirectory}
            onClick={onChooseCreationDirectory}
          >
            {choosingCreationDirectory ? "正在选择…" : "新建想法库…"}
          </button>
          <span />
          <button type="button" disabled={busy} onClick={close}>取消</button>
        </footer>
      </section>
    </DialogPresentation>
  );
}
