import type { AiJob, AiJobKind, ThoughtDocument } from "../types";
import { documentSelectionForPolish } from "./windowState";

export function canOpenAiTask(document: ThoughtDocument | null, task: AiJob | undefined, applying: boolean) {
  return Boolean(document && !document.isDraft && !applying && (task || document.body.trim()));
}

export function latestDocumentTask(jobs: readonly AiJob[], documentId: string, kind: AiJobKind) {
  const matching = jobs.filter((job) => !job.options?.sideDraft && job.documentId === documentId && job.kind === kind);
  const active = matching.filter((job) => ["queued", "running", "awaiting_review"].includes(job.status));
  return [...(active.length ? active : matching)].sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id))[0];
}

export async function bodyHash(body: string) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function captureQueuedPolishSelection(document: ThoughtDocument) {
  const { selectionStart, selectionEnd } = documentSelectionForPolish(document);
  return { selectionStart, selectionEnd, bodyHash: await bodyHash(document.body) };
}

export async function queuedPolishSelection(job: Pick<AiJob, "options">, body: string) {
  const snapshot = job.options.selection;
  if (snapshot === undefined) return { selectionStart: 0, selectionEnd: body.length, originalText: body };
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) throw new Error("保存的润色范围无效，请重新生成。");
  const { selectionStart, selectionEnd, bodyHash: expected } = snapshot as Record<string, unknown>;
  if (typeof selectionStart !== "number" || typeof selectionEnd !== "number" ||
      !Number.isInteger(selectionStart) || !Number.isInteger(selectionEnd) ||
      selectionStart < 0 || selectionEnd <= selectionStart || selectionEnd > body.length ||
      typeof expected !== "string" || expected !== await bodyHash(body)) {
    throw new Error("正文或润色范围自提交后已经变化，本次没有发送请求；请重新选择并生成。");
  }
  return { selectionStart, selectionEnd, originalText: body.slice(selectionStart, selectionEnd) };
}
