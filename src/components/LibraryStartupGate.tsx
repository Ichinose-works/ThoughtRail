import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { WindowLoading } from "./WindowLoading";
import {
  createLibraryInWindow,
  canRelocateLibrary,
  inspectLibraryCreationPath,
  inspectLibraryPath,
  isLibraryReadyToOpen,
  KNOWN_LIBRARY_STATUS_LABELS,
  openLibraryInWindow,
  normalizeLibraryName,
  pickLibraryDirectory,
  type KnownLibraryView,
  type LibraryOpenReceipt
} from "../services/libraries";
import {
  bootstrapLibraryForWindow,
  bootstrapLibraryForWindowOnce,
  rememberReadyLibraryForWindow,
  type LibraryBootstrapResult
} from "../services/libraryBootstrap";

interface LibraryStartupGateProps {
  windowLabel: string;
  children: (
    receipt: LibraryOpenReceipt,
    replaceReceipt: (receipt: LibraryOpenReceipt) => void
  ) => ReactNode;
}

function LibraryRow({
  library,
  busy,
  onOpen
}: {
  library: KnownLibraryView;
  busy: boolean;
  onOpen: (library: KnownLibraryView) => void;
}) {
  const ready = isLibraryReadyToOpen(library);
  return (
    <button
      type="button"
      className="library-startup-row"
      disabled={busy || !ready}
      onClick={() => onOpen(library)}
      title={library.error ?? library.path}
    >
      <span className="library-startup-row__identity">
        <strong>{library.name ?? "未知想法库"}</strong>
        <small>{library.path || "没有可用路径"}</small>
      </span>
      <span className={`library-startup-row__status${ready ? " is-ready" : ""}`}>
        {KNOWN_LIBRARY_STATUS_LABELS[library.status]}
      </span>
    </button>
  );
}

export function LibraryStartupGate({ windowLabel, children }: LibraryStartupGateProps) {
  const [result, setResult] = useState<LibraryBootstrapResult | null>(null);
  const [busy, setBusy] = useState(true);
  const [actionError, setActionError] = useState<string | null>(null);
  const [createPath, setCreatePath] = useState<string | null>(null);
  const [createName, setCreateName] = useState("新想法库");

  useEffect(() => {
    let cancelled = false;
    void bootstrapLibraryForWindowOnce(windowLabel).then((next) => {
      if (cancelled) return;
      setResult(next);
      setBusy(false);
    });
    return () => {
      cancelled = true;
    };
  }, [windowLabel]);

  const knownLibraries = useMemo(() => {
    if (result?.kind !== "selection" || !result.startupState) return [];
    const seen = new Set<string>();
    return result.startupState.knownLibraries.filter((library) => {
      const key = `${library.libraryId ?? ""}|${library.path.toLocaleLowerCase()}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }, [result]);

  const replaceReceipt = useCallback((receipt: LibraryOpenReceipt) => {
    rememberReadyLibraryForWindow(windowLabel, receipt);
    setResult({ kind: "ready", receipt });
  }, [windowLabel]);

  if (result?.kind === "ready") {
    return <>{children(result.receipt, replaceReceipt)}</>;
  }
  if (!result) return <WindowLoading />;

  async function run(action: () => Promise<LibraryOpenReceipt>) {
    setBusy(true);
    setActionError(null);
    try {
      const receipt = await action();
      rememberReadyLibraryForWindow(windowLabel, receipt);
      setResult({ kind: "ready", receipt });
    } catch (error) {
      setActionError(String(error));
    } finally {
      setBusy(false);
    }
  }

  async function retryStartup() {
    setBusy(true);
    setActionError(null);
    const next = await bootstrapLibraryForWindow();
    if (next.kind === "ready") rememberReadyLibraryForWindow(windowLabel, next.receipt);
    setResult(next);
    setBusy(false);
  }

  async function chooseExistingLibrary(expectedLibraryId: string | null = null) {
    if (busy) return;
    setActionError(null);
    setBusy(true);
    let path: string | null;
    try {
      path = await pickLibraryDirectory("open");
    } catch (error) {
      setActionError(String(error));
      setBusy(false);
      return;
    }
    if (!path) { setBusy(false); return; }
    try {
      const relocating = expectedLibraryId !== null;
      const inspection = await inspectLibraryPath(path, expectedLibraryId, relocating);
      if (!isLibraryReadyToOpen(inspection)) {
        setActionError(inspection.error ?? `所选文件夹${KNOWN_LIBRARY_STATUS_LABELS[inspection.status]}`);
        return;
      }
      const receipt = await openLibraryInWindow(inspection.path, expectedLibraryId ?? inspection.libraryId, relocating);
      rememberReadyLibraryForWindow(windowLabel, receipt);
      setResult({ kind: "ready", receipt });
    } catch (error) {
      setActionError(String(error));
    } finally {
      setBusy(false);
    }
  }

  async function chooseCreateDirectory() {
    setActionError(null);
    let path: string | null;
    try {
      path = await pickLibraryDirectory("create");
    } catch (error) {
      setActionError(String(error));
      return;
    }
    if (!path) return;
    try {
      const target = await inspectLibraryCreationPath(path);
      if (target.status !== "empty") {
        setCreatePath(null);
        setActionError(target.error ?? "所选文件夹不能用于创建新想法库。");
        return;
      }
      setCreatePath(target.path);
      setCreateName(target.suggestedName);
    } catch (error) {
      setActionError(`无法检查新想法库目标：${String(error)}`);
    }
  }

  const selection = result?.kind === "selection" ? result : null;
  const lockedToBoundLibrary = selection?.windowAlreadyBound ?? false;
  const displayedError = actionError ?? selection?.error ?? null;

  return (
    <main className="library-startup-shell">
      <section className="library-startup-panel" aria-live="polite">
        <header className="library-startup-header">
          <span className="library-startup-mark" aria-hidden="true">▥</span>
          <div>
            <span>ThoughtRail</span>
            <h1>选择想法库</h1>
          </div>
        </header>

          <>
            <p className="library-startup-intro">
              {lockedToBoundLibrary
                ? "当前完整窗口已经继承父窗口的库绑定。修复磁盘问题后可以重试，不会改绑到其他库。"
                : "ThoughtRail 不会在失效路径上自动创建空库。请选择已有库，或明确在空文件夹中创建新库。"}
            </p>
            {displayedError && <p className="library-startup-error">{displayedError}</p>}

            {!lockedToBoundLibrary && knownLibraries.length > 0 && (
              <div className="library-startup-known" aria-label="已知想法库">
                <h2>最近使用</h2>
                {knownLibraries.map((library) => (
                  <div key={`${library.libraryId ?? "unknown"}-${library.path}`}>
                  <LibraryRow
                    key={`${library.libraryId ?? "unknown"}-${library.path}`}
                    library={library}
                    busy={busy}
                    onOpen={(item) => void run(() => openLibraryInWindow(item.path, item.libraryId))}
                  />
                  {canRelocateLibrary(library) && <button type="button" className="library-relocate-action" disabled={busy}
                    onClick={() => void chooseExistingLibrary(library.libraryId)}>重新定位“{library.name ?? "该想法库"}”…</button>}
                  </div>
                ))}
              </div>
            )}

            {createPath && !lockedToBoundLibrary && (
              <form
                className="library-startup-create"
                onSubmit={(event) => {
                  event.preventDefault();
                  const validation = normalizeLibraryName(createName);
                  if (validation.error) {
                    setActionError(validation.error);
                    return;
                  }
                  void run(() => createLibraryInWindow(createPath, validation.name));
                }}
              >
                <label>
                  <span>新想法库名称</span>
                  <input
                    value={createName}
                    maxLength={80}
                    autoFocus
                    onChange={(event) => setCreateName(event.target.value)}
                  />
                </label>
                <small>{createPath}</small>
                <div>
                  <button type="button" onClick={() => setCreatePath(null)}>取消</button>
                  <button type="submit" className="is-primary" disabled={busy || !createName.trim()}>
                    创建并打开
                  </button>
                </div>
              </form>
            )}

            <footer className="library-startup-actions">
              <button type="button" disabled={busy} onClick={() => void retryStartup()}>重试</button>
              {!lockedToBoundLibrary && (
                <>
                  {selection?.startupState && canRelocateLibrary(selection.startupState.candidate) &&
                    !knownLibraries.some(library => library.libraryId === selection.startupState?.candidate.libraryId) &&
                    <button type="button" disabled={busy} onClick={() => void chooseExistingLibrary(selection.startupState!.candidate.libraryId)}>重新定位此库…</button>}
                  <button type="button" disabled={busy} onClick={() => void chooseExistingLibrary()}>
                    选择已有库
                  </button>
                  <button type="button" className="is-primary" disabled={busy} onClick={() => void chooseCreateDirectory()}>
                    在空文件夹中新建
                  </button>
                </>
              )}
            </footer>
          </>
      </section>
    </main>
  );
}
