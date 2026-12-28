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
  importFolderName: string;
  creationFolderName?: string;
  totalDocumentCount: number;
  noActiveTab?: boolean;
}

function quickCaptureActions(importFolderName: string) {
  return {
    primaryAction: { kind: "quickCapture", label: "快速记录" } as const,
    secondaryAction: { kind: "import", label: `导入到${importFolderName}` } as const
  };
}

export function resolveWorkspaceEmptyState({
  loading,
  loadError,
  query,
  selectedFlowOnly,
  activeFolderId,
  activeFolderName,
  importFolderName,
  creationFolderName = ROOT_FOLDER_LABEL,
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
      description: "正在读取本地文档和当前窗口状态。",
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
      description: "从侧栏选择一篇文档，或新建想法继续记录。",
      ...quickCaptureActions(importFolderName)
    };
  }
  if (trimmedQuery) {
    return {
      title: "当前范围没有匹配结果",
      description: `没有找到与“${displayedQuery}”匹配的文档，搜索范围没有被改变。`,
      primaryAction: { kind: "clearSearch", label: "清除搜索" },
      secondaryAction: null
    };
  }
  if (selectedFlowOnly) {
    return {
      title: "选中的文档已不在当前范围内",
      description: "可以恢复显示当前范围内的全部文档。",
      primaryAction: { kind: "showAllDocuments", label: "显示全部文档" },
      secondaryAction: null
    };
  }
  if (activeFolderId === RECENT_FOLDER_ID) {
    return {
      title: "最近 7 天没有修改过的文档",
      description: `快速记录会在“${creationFolderName}”中新建，也可以导入已有文本。`,
      ...quickCaptureActions(importFolderName)
    };
  }
  if (totalDocumentCount === 0) {
    return {
      title: "还没有任何想法",
      description: `快速记录会在“${creationFolderName}”中新建，也可以导入已有文本。`,
      ...quickCaptureActions(importFolderName)
    };
  }
  return {
    title: activeFolderId === ROOT_FOLDER_ID
      ? `${ROOT_FOLDER_LABEL}还没有文档`
      : `“${activeFolderName}”中还没有文档`,
    description: activeFolderId === ROOT_FOLDER_ID
      ? `可以快速记录一个新想法，或把已有文本导入${ROOT_FOLDER_LABEL}。`
      : `快速记录会在“${creationFolderName}”中新建；也可以把已有文本导入到“${importFolderName}”。`,
    ...quickCaptureActions(importFolderName)
  };
}
