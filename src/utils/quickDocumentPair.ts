import type { ThoughtDocument, ViewMode } from "../types";
import type { DocumentSearchFields } from "./library";
import { parseWorkspaceFlowAnchor, type WorkspaceRecovery } from "./workspaceRecovery";

export interface QuickDocumentPair {
  ids: [string, string];
  origin: {
    viewMode: ViewMode;
    activeId: string | null;
    previewId: string | null;
    folderId: string;
    search: { query: string; fields: DocumentSearchFields; wholeLibrary: boolean; fuzzy?: boolean };
    flowAnchor?: WorkspaceRecovery["flowAnchor"];
    selection: { ids: string[]; mode: boolean; flowOnly: boolean };
  };
}

export function canPairDocument(doc: ThoughtDocument) {
  return !doc.isDraft && doc.status !== "trashed" && doc.draftVisible !== false;
}

export function parseQuickDocumentPair(value: unknown): QuickDocumentPair | undefined {
  if (!value || typeof value !== "object") return;
  const pair = value as QuickDocumentPair;
  const validId = (id: unknown) => typeof id === "string" && id.length > 0 && id.length <= 2048;
  const optionalId = (id: unknown) => id === null || validId(id);
  const origin = pair.origin;
  if (Array.isArray(pair.ids) && pair.ids.length === 2 && pair.ids.every(validId) && pair.ids[0] !== pair.ids[1] &&
      origin && (origin.viewMode === "single" || origin.viewMode === "flow") &&
      validId(origin.folderId) && optionalId(origin.activeId) && optionalId(origin.previewId) &&
      typeof origin.search?.query === "string" && ["all", "title", "body"].includes(origin.search.fields) &&
      typeof origin.search.wholeLibrary === "boolean" && (origin.search.fuzzy === undefined || typeof origin.search.fuzzy === "boolean") &&
      Array.isArray(origin.selection?.ids) && origin.selection.ids.length <= 10000 &&
      origin.selection.ids.every(validId) && typeof origin.selection.mode === "boolean" &&
      typeof origin.selection.flowOnly === "boolean") return { ...pair, origin: { ...origin, flowAnchor: parseWorkspaceFlowAnchor(origin.flowAnchor) } };
}

export function remapQuickDocumentPair(pair: QuickDocumentPair | undefined, mapping: Record<string, string>) {
  if (!pair) return;
  const id = (value: string) => mapping[value] ?? value;
  const { origin } = pair;
  return parseQuickDocumentPair({
    ids: pair.ids.map(id),
    origin: { ...origin, activeId: origin.activeId && id(origin.activeId),
      previewId: origin.previewId && id(origin.previewId),
      flowAnchor: origin.flowAnchor && { ...origin.flowAnchor, anchor: { ...origin.flowAnchor.anchor, documentId: id(origin.flowAnchor.anchor.documentId) } },
      selection: { ...origin.selection, ids: origin.selection.ids.map(id) } }
  });
}
