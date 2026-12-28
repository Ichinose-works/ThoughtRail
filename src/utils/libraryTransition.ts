import type { LibraryOpenReceipt } from "../services/libraries";
import type { WindowLibraryContext } from "../services/windowing";

export type LibraryTransitionFailureStage = "queue" | "localAi" | "vault" | "switch";

export type LibraryTransitionResult<Receipt = LibraryOpenReceipt> =
  | { ok: true; receipt: Receipt }
  | { ok: false; stage: LibraryTransitionFailureStage; error: string };

export interface LibraryTransitionDependencies<Receipt = LibraryOpenReceipt> {
  prepareQueue: () => Promise<boolean>;
  resumeQueue: () => void;
  prepareLocalAi: () => Promise<boolean>;
  resumeLocalAi: () => void;
  flushVault: () => Promise<boolean>;
  switchLibrary: () => Promise<Receipt>;
}

export function libraryTransitionChangedBinding(
  current: WindowLibraryContext | null,
  receipt: LibraryOpenReceipt
): boolean {
  return current === null ||
    current.libraryId !== receipt.context.libraryId ||
    current.bindingGeneration !== receipt.context.bindingGeneration;
}

export async function runSafeLibraryTransition<Receipt = LibraryOpenReceipt>(
  dependencies: LibraryTransitionDependencies<Receipt>
): Promise<LibraryTransitionResult<Receipt>> {
  let queueTransitionStarted = false;
  let localAiTransitionStarted = false;
  let committed = false;
  try {
    queueTransitionStarted = true;
    if (!(await dependencies.prepareQueue())) {
      return {
        ok: false,
        stage: "queue",
        error: "本窗口的 AI 队列任务未能安全停止。"
      };
    }

    localAiTransitionStarted = true;
    if (!(await dependencies.prepareLocalAi())) {
      return {
        ok: false,
        stage: "localAi",
        error: "本窗口的 AI 请求未能安全结束。"
      };
    }

    if (!(await dependencies.flushVault())) {
      return {
        ok: false,
        stage: "vault",
        error: "仍有正文或窗口视图状态未能安全保存。"
      };
    }

    try {
      const receipt = await dependencies.switchLibrary();
      committed = true;
      return { ok: true, receipt };
    } catch (error) {
      return {
        ok: false,
        stage: "switch",
        error: String(error)
      };
    }
  } finally {
    if (!committed) {
      if (localAiTransitionStarted) dependencies.resumeLocalAi();
      if (queueTransitionStarted) dependencies.resumeQueue();
    }
  }
}
