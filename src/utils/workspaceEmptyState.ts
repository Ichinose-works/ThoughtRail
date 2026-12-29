import { RECENT_FOLDER_ID, ROOT_FOLDER_ID, ROOT_FOLDER_LABEL } from "./library";

export type WorkspaceEmptyActionKind =
  | "clearSearch"
  | "showAllDocuments"
  | "quickCapture"
  | "import";

export interface WorkspaceEmptyActionModel {
  kind: WorkspaceEmptyActionKind;
  label: string;
}

export interface WorkspaceEmptyStateModel {
  title: string;
  description: string;
  primaryAction: WorkspaceEmptyActionModel | null;
  secondaryAction: WorkspaceEmptyActionModel | null;
}

interface WorkspaceEmptyStateOptions {
  loading: boolean;
  loadError: string | null;
  query: string;
  selectedFlowOnly: boolean;
  activeFolderId: string;
  activeFolderName: string;
  creationFolderName?: string;
  totalDocumentCount: number;
  noActiveTab?: boolean;
}

const startWriting = {
  primaryAction: { kind: "quickCapture", label: "新建想法" },
  secondaryAction: { kind: "import", label: "导入…" }
} as const;

export function resolveWorkspaceEmptyState({
  loading,
  loadError,
  query,
  selectedFlowOnly,
  activeFolderId,
  activeFolderName,
  creationFolderName,
  totalDocumentCount,
  noActiveTab = false
}: WorkspaceEmptyStateOptions): WorkspaceEmptyStateModel {
  const trimmedQuery = query.trim();
  const displayedQuery = trimmedQuery.length > 48
    ? `${trimmedQuery.slice(0, 48)}…`
    : trimmedQuery;

  if (loading) {
    return {
      title: "正在打开想法库…",
      description: "",
      primaryAction: null,
      secondaryAction: null
    };
  }
  if (loadError) {
    return {
      title: "想法库暂时无法显示",
      description: loadError,
      primaryAction: null,
      secondaryAction: null
    };
  }
  if (noActiveTab && totalDocumentCount > 0) {
    return {
      title: "尚未打开文档",
      description: "",
      ...startWriting
    };
  }
  if (trimmedQuery) {
    return {
      title: `没有找到「${displayedQuery}」`,
      description: "只查找了当前范围。",
      primaryAction: { kind: "clearSearch", label: "清除搜索" },
      secondaryAction: null
    };
  }
  if (selectedFlowOnly) {
    return {
      title: "选中的文档不在当前范围内",
      description: "",
      primaryAction: { kind: "showAllDocuments", label: "显示全部文档" },
      secondaryAction: null
    };
  }
  if (activeFolderId === RECENT_FOLDER_ID) {
    return {
      title: "最近 7 天没有修改过文档",
      description: "",
      ...startWriting
    };
  }
  if (totalDocumentCount === 0) {
    return {
      title: "还没有想法",
      description: "",
      ...startWriting
    };
  }
  const folderName = activeFolderId === ROOT_FOLDER_ID ? ROOT_FOLDER_LABEL : activeFolderName;
  return {
    title: `「${folderName}」里还没有文档`,
    // Only worth saying when a new idea will not land in the folder on screen.
    description: creationFolderName && creationFolderName !== folderName ? `新建的想法会放进「${creationFolderName}」。` : "",
    ...startWriting
  };
}
