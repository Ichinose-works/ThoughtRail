import { initializeVault } from "./vault";
import {
  getLibraryStartupState,
  isLibraryReadyToOpen,
  openLibraryInWindow,
  resumeBoundLibraryInWindow,
  type LibraryOpenReceipt,
  type LibraryStartupState
} from "./libraries";
import { getWindowLibraryContext } from "./windowing";

export type LibraryBootstrapResult =
  | { kind: "ready"; receipt: LibraryOpenReceipt }
  | {
      kind: "selection";
      startupState: LibraryStartupState | null;
      error: string | null;
      windowAlreadyBound: boolean;
    };

export interface LibraryBootstrapDependencies {
  getWindowContext: typeof getWindowLibraryContext;
  resumeBound: typeof resumeBoundLibraryInWindow;
  getStartupState: typeof getLibraryStartupState;
  initializeDefault: typeof initializeVault;
  openLibrary: typeof openLibraryInWindow;
}

const defaultDependencies: LibraryBootstrapDependencies = {
  getWindowContext: getWindowLibraryContext,
  resumeBound: resumeBoundLibraryInWindow,
  getStartupState: getLibraryStartupState,
  initializeDefault: initializeVault,
  openLibrary: openLibraryInWindow
};

export async function bootstrapLibraryForWindow(
  dependencies: LibraryBootstrapDependencies = defaultDependencies
): Promise<LibraryBootstrapResult> {
  let windowAlreadyBound = false;
  try {
    await dependencies.getWindowContext();
    windowAlreadyBound = true;
  } catch {
    // An unbound main window is the normal state before startup selection.
  }

  if (windowAlreadyBound) {
    try {
      return { kind: "ready", receipt: await dependencies.resumeBound() };
    } catch (error) {
      return {
        kind: "selection",
        startupState: null,
        error: `无法恢复当前窗口已绑定的想法库：${String(error)}`,
        windowAlreadyBound: true
      };
    }
  }

  let startupState: LibraryStartupState;
  try {
    startupState = await dependencies.getStartupState();
  } catch (error) {
    return {
      kind: "selection",
      startupState: null,
      error: `无法读取最近想法库记录：${String(error)}`,
      windowAlreadyBound: false
    };
  }

  if (startupState.status === "defaultCompatibility") {
    try {
      const vault = await dependencies.initializeDefault();
      const context = await dependencies.getWindowContext();
      return { kind: "ready", receipt: { vault, context, created: false } };
    } catch (error) {
      return {
        kind: "selection",
        startupState,
        error: `无法初始化默认想法库：${String(error)}`,
        windowAlreadyBound: false
      };
    }
  }

  if (!isLibraryReadyToOpen(startupState.candidate)) {
    return {
      kind: "selection",
      startupState,
      error: startupState.candidate.error,
      windowAlreadyBound: false
    };
  }

  try {
    const receipt = await dependencies.openLibrary(
      startupState.candidate.path,
      startupState.candidate.libraryId
    );
    return { kind: "ready", receipt };
  } catch (error) {
    return {
      kind: "selection",
      startupState,
      error: `无法打开启动想法库：${String(error)}`,
      windowAlreadyBound: false
    };
  }
}

const startupByWindow = new Map<string, Promise<LibraryBootstrapResult>>();

export function bootstrapLibraryForWindowOnce(
  windowLabel: string
): Promise<LibraryBootstrapResult> {
  const existing = startupByWindow.get(windowLabel);
  if (existing) return existing;
  const startup = bootstrapLibraryForWindow();
  startupByWindow.set(windowLabel, startup);
  return startup;
}

export function rememberReadyLibraryForWindow(
  windowLabel: string,
  receipt: LibraryOpenReceipt
) {
  startupByWindow.set(windowLabel, Promise.resolve({ kind: "ready", receipt }));
}

export function rememberRenamedLibraryForWindow(
  windowLabel: string,
  context: LibraryOpenReceipt["context"]
) {
  const existing = startupByWindow.get(windowLabel);
  if (!existing) return;
  startupByWindow.set(windowLabel, existing.then((result) => {
    if (
      result.kind !== "ready" ||
      result.receipt.context.libraryId !== context.libraryId ||
      result.receipt.context.bindingGeneration !== context.bindingGeneration
    ) {
      return result;
    }
    return {
      kind: "ready" as const,
      receipt: {
        ...result.receipt,
        vault: { ...result.receipt.vault, name: context.libraryName },
        context
      }
    };
  }));
}
