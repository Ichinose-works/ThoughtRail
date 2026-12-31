export type ShortcutActionId =
  | "navigateBack"
  | "navigateForward"
  | "newDocument"
  | "retainDocument"
  | "completeDocument"
  | "trashDocument"
  | "closeDocumentTab"
  | "nextDocumentTab"
  | "previousDocumentTab"
  | "toggleSidebar"
  | "focusSearch"
  | "commandPalette"
  | "focusMode"
  | "openFlow"
  | "toggleSideDraft"
  | "switchLibrary"
  | "markDiagnosticMoment"
  | "previewGuide"
  | "editTitle"
  | "addTitleFragment"
  | "nameByNumber"
  | "nameByDate"
  | "toggleDraftTitles"
  | "insertFold"
  | "collectSideExcerpt"
  | "pasteTxt"
  | "pasteMarkdown"
  | "generateTitle"
  | "polish"
  | "organize"
  | "bold"
  | "italic"
  | "underline"
  | "strike"
  | "moveLineUp"
  | "moveLineDown"
  | "moveWordLeft"
  | "moveWordRight"
  | "selectWordLeft"
  | "selectWordRight"
  | "redo"
  | "alternateRedo"
  | "comment"
  | "paragraphNote"
  | "footnote";

export interface LinePrefixPreset { id: string; name: string; template: string; start: number; shortcut: string }
export type ShortcutPreferences = Record<ShortcutActionId, string> & { linePrefixes?: LinePrefixPreset[] };
export const DEFAULT_LINE_PREFIX_PRESETS: readonly LinePrefixPreset[] = [
  { id: "bullet", name: "短横线列表", template: "- ", start: 1, shortcut: "" },
  { id: "number", name: "递增编号", template: "{n}. ", start: 1, shortcut: "" }
];

export type FolderMoveShortcutOperation = "library" | "aggregate";

export interface FolderMoveShortcutBinding {
  libraryId: string;
  folderId: string;
  operation: FolderMoveShortcutOperation;
  shortcut: string;
}

export interface FolderMoveShortcutTarget {
  folderId: string;
  operation: FolderMoveShortcutOperation;
  /** Original folder names from the root, preserving names that contain a separator. */
  path?: string[];
  /** Current name or path for display only. Bindings always use the folder ID. */
  label: string;
}

export interface ShortcutDefinition {
  id: ShortcutActionId;
  label: string;
  description: string;
  group: "导航与窗口" | "标题与 AI" | "编辑器";
  editorOnly?: boolean;
  allowModifierOnly?: boolean;
}

export const SHORTCUT_STORAGE_KEY = "thoughtrail.shortcuts.v1";

export const SHORTCUT_DEFINITIONS: readonly ShortcutDefinition[] = [
  { id: "navigateBack", label: "返回上一文档", description: "恢复本窗口上次阅读位置", group: "导航与窗口" },
  { id: "navigateForward", label: "前进到下一文档", description: "沿本窗口导航记录前进", group: "导航与窗口" },
  { id: "newDocument", label: "新建文档", description: "多页签关闭时在新的完整窗口中创建", group: "导航与窗口" },
  { id: "retainDocument", label: "留下这篇新稿", description: "清空后关闭也不会自动删除", group: "导航与窗口" },
  { id: "completeDocument", label: "移入「已解决」", description: "放到所在文件夹的「已解决」里，继续显示这篇", group: "导航与窗口" },
  { id: "trashDocument", label: "删除当前文档", description: "移入回收站，可以撤销", group: "导航与窗口" },
  { id: "closeDocumentTab", label: "关闭当前页签", description: "仅多页签单篇窗口，保存后关闭", group: "导航与窗口" },
  { id: "nextDocumentTab", label: "下一个页签", description: "按页签栏顺序循环切换，不关闭文档", group: "导航与窗口" },
  { id: "previousDocumentTab", label: "上一个页签", description: "按页签栏顺序反向循环切换", group: "导航与窗口" },
  { id: "toggleSidebar", label: "显示/隐藏目录", description: "切换左侧目录", group: "导航与窗口" },
  { id: "focusSearch", label: "在左栏搜索", description: "逐条列出全部结果，可限定范围", group: "导航与窗口" },
  { id: "commandPalette", label: "搜索", description: "文档、文件夹和命令", group: "导航与窗口" },
  { id: "focusMode", label: "专注", description: "只留正文，再按一次退出", group: "导航与窗口" },
  { id: "openFlow", label: "一图流（连续阅读）", description: "把当前文档所在的文件夹连成一页，再按一次回到这一篇", group: "导航与窗口" },
  { id: "toggleSideDraft", label: "打开或收起侧稿", description: "在正文旁边写草稿", group: "导航与窗口" },
  { id: "switchLibrary", label: "切换想法库", description: "打开库选择器，不循环切换", group: "导航与窗口" },
  { id: "markDiagnosticMoment", label: "记下刚才的问题", description: "标记诊断时刻，保存前后 2 分钟的记录，可附一句说明", group: "导航与窗口" },
  { id: "previewGuide", label: "悬停预览引导键", description: "按住立即预览鼠标下的目录文档，松开恢复", group: "导航与窗口", allowModifierOnly: true },
  { id: "editTitle", label: "人工修改标题", description: "用正文选区命名、预览已加入的片段，或编辑当前标题", group: "标题与 AI" },
  { id: "addTitleFragment", label: "将选段加入标题", description: "依次收集同一篇的文字，再用命名快捷键预览", group: "标题与 AI", editorOnly: true },
  { id: "nameByNumber", label: "用文件夹名和序号命名", description: "写入当前文档的正式标题", group: "标题与 AI" },
  { id: "nameByDate", label: "用文件夹名和日期命名", description: "使用文档创建日写入正式标题", group: "标题与 AI" },
  { id: "toggleDraftTitles", label: "显示或隐藏拟定标题", description: "切换文档显示名，编辑拟题后保存即可正式命名", group: "标题与 AI" },
  { id: "insertFold", label: "插入折叠块", description: "包裹选区或插入空块", group: "编辑器", editorOnly: true },
  { id: "collectSideExcerpt", label: "把选区收进侧稿", description: "选中文字在正文里隐藏，位置不变，改在本篇最近使用的侧稿里显示", group: "编辑器", editorOnly: true },
  { id: "pasteTxt", label: "粘贴为 TXT 附件", description: "将剪贴板文本保存至当前库", group: "编辑器", editorOnly: true },
  { id: "pasteMarkdown", label: "粘贴为 Markdown 附件", description: "将剪贴板文本保存至当前库", group: "编辑器", editorOnly: true },
  { id: "generateTitle", label: "生成标题", description: "为当前文档生成标题建议", group: "标题与 AI" },
  { id: "polish", label: "润色", description: "润色选区；无选区时润色全文", group: "标题与 AI" },
  { id: "organize", label: "AI 分类与标签", description: "生成分类和标签建议", group: "标题与 AI" },
  { id: "bold", label: "粗体", description: "切换 **粗体**", group: "编辑器", editorOnly: true },
  { id: "italic", label: "斜体", description: "切换 *斜体*", group: "编辑器", editorOnly: true },
  { id: "underline", label: "下划线", description: "切换选区或当前行的下划线；跨行使用 /_…_/", group: "编辑器", editorOnly: true },
  { id: "strike", label: "删除线", description: "切换选区或当前行的 ~~删除线~~", group: "编辑器", editorOnly: true },
  { id: "moveLineUp", label: "向上移动行", description: "移动当前行或连续选中行", group: "编辑器", editorOnly: true },
  { id: "moveLineDown", label: "向下移动行", description: "移动当前行或连续选中行", group: "编辑器", editorOnly: true },
  { id: "moveWordLeft", label: "向前移动一个词", description: "使用本机中英文词边界", group: "编辑器", editorOnly: true },
  { id: "moveWordRight", label: "向后移动一个词", description: "使用本机中英文词边界", group: "编辑器", editorOnly: true },
  { id: "selectWordLeft", label: "向前按词选择", description: "保留选区起点，按相同词边界移动", group: "编辑器", editorOnly: true },
  { id: "selectWordRight", label: "向后按词选择", description: "保留选区起点，按相同词边界移动", group: "编辑器", editorOnly: true },
  { id: "redo", label: "重做", description: "正文焦点重做正文；侧栏焦点重做目录操作", group: "编辑器", editorOnly: true },
  { id: "alternateRedo", label: "重做（备用）", description: "与重做调用相同，并按当前焦点选择历史", group: "编辑器", editorOnly: true },
  { id: "comment", label: "注释化文本", description: "切换选区或当前行的注释化", group: "编辑器", editorOnly: true },
  { id: "paragraphNote", label: "在侧稿中备注", description: "引用选中文字并打开本篇的段落备注侧稿", group: "编辑器", editorOnly: true },
  { id: "footnote", label: "插入脚注", description: "插入维基式脚注引用与定义", group: "编辑器", editorOnly: true }
] as const;

export const DEFAULT_SHORTCUT_PREFERENCES: ShortcutPreferences = {
  navigateBack: "Alt+ArrowLeft",
  navigateForward: "Alt+ArrowRight",
  newDocument: "Ctrl+N",
  retainDocument: "Ctrl+Shift+S",
  completeDocument: "Ctrl+Shift+Enter",
  trashDocument: "Ctrl+D",
  closeDocumentTab: "Ctrl+W",
  nextDocumentTab: "Ctrl+Tab",
  previousDocumentTab: "Ctrl+Shift+Tab",
  toggleSidebar: "Ctrl+\\",
  focusSearch: "Ctrl+Shift+F",
  commandPalette: "Ctrl+K",
  focusMode: "Ctrl+Shift+E",
  openFlow: "Ctrl+Alt+R",
  toggleSideDraft: "Ctrl+Shift+\\",
  switchLibrary: "Ctrl+Shift+P",
  markDiagnosticMoment: "Ctrl+Alt+Shift+D",
  previewGuide: "Alt",
  editTitle: "Shift+F2",
  addTitleFragment: "Ctrl+Shift+F2",
  nameByNumber: "Ctrl+Alt+N",
  nameByDate: "Ctrl+Alt+D",
  toggleDraftTitles: "Ctrl+Alt+T",
  insertFold: "Ctrl+Alt+B",
  collectSideExcerpt: "Ctrl+Alt+J",
  pasteTxt: "Ctrl+Alt+V",
  pasteMarkdown: "Ctrl+Alt+Shift+V",
  generateTitle: "Ctrl+Shift+T",
  polish: "Ctrl+Shift+L",
  organize: "Ctrl+Shift+O",
  bold: "Ctrl+B",
  italic: "Ctrl+I",
  underline: "Ctrl+U",
  strike: "Ctrl+Shift+X",
  moveLineUp: "Ctrl+Shift+ArrowUp",
  moveLineDown: "Ctrl+Shift+ArrowDown",
  moveWordLeft: "Ctrl+ArrowLeft",
  moveWordRight: "Ctrl+ArrowRight",
  selectWordLeft: "Ctrl+Shift+ArrowLeft",
  selectWordRight: "Ctrl+Shift+ArrowRight",
  redo: "Ctrl+Y",
  alternateRedo: "Ctrl+Shift+Z",
  comment: "Ctrl+`",
  paragraphNote: "Ctrl+Alt+M",
  footnote: "Ctrl+Alt+F"
};

const codeLabels: Record<string, string> = {
  Backquote: "`",
  Backslash: "\\",
  BracketLeft: "[",
  BracketRight: "]",
  Comma: ",",
  Equal: "=",
  Minus: "-",
  Period: ".",
  Quote: "'",
  Semicolon: ";",
  Slash: "/",
  Space: "Space"
};

const modifierCodes = new Set([
  "AltLeft", "AltRight", "ControlLeft", "ControlRight", "ShiftLeft", "ShiftRight",
  "MetaLeft", "MetaRight"
]);

/** The on-disk spelling must be a combination the keyboard recorder can actually produce. */
export function isRecordedShortcut(value: string): boolean {
  if (value === "Alt") return true;
  const match = /^(?:Ctrl\+)?(?:Alt\+)?(?:Shift\+)?([^+]+)$/.exec(value);
  if (!match) return false;
  const primary = match[1];
  return /^[A-Z0-9]$/.test(primary) || /^F(?:[2-9]|1[0-2])$/.test(primary) ||
    /^Arrow(?:Up|Down|Left|Right)$/.test(primary) || ["Escape", "Enter", "Tab"].includes(primary) ||
    Object.values(codeLabels).includes(primary);
}

function primaryKeyLabel(event: Pick<KeyboardEvent, "code" | "key">): string | null {
  if (/^Key[A-Z]$/.test(event.code)) return event.code.slice(3);
  if (/^Digit[0-9]$/.test(event.code)) return event.code.slice(5);
  if (/^F(?:[2-9]|1[0-2])$/.test(event.code)) return event.code;
  // Some Windows input providers report function keys without a physical code.
  if ((!event.code || event.code === "Unidentified") && /^F(?:[2-9]|1[0-2])$/.test(event.key)) return event.key;
  if (codeLabels[event.code]) return codeLabels[event.code];
  if (event.code === "Escape") return "Escape";
  if (event.code === "Enter" || event.code === "NumpadEnter" || event.key === "Enter") return "Enter";
  if (event.code === "Tab" || ((!event.code || event.code === "Unidentified") && event.key === "Tab")) return "Tab";
  if (/^Arrow(?:Up|Down|Left|Right)$/.test(event.code)) return event.code;
  if (modifierCodes.has(event.code)) return null;
  if (event.key.length === 1 && /[A-Za-z0-9]/.test(event.key)) return event.key.toUpperCase();
  return null;
}

export function shortcutFromKeyboardEvent(
  event: Pick<KeyboardEvent, "altKey" | "code" | "ctrlKey" | "isComposing" | "key" | "metaKey" | "shiftKey">
): string | null {
  if (event.isComposing || event.key === "Process" || event.metaKey) return null;
  const primary = primaryKeyLabel(event);
  if (!primary) {
    if (event.code.startsWith("Alt") && event.altKey && !event.ctrlKey && !event.shiftKey) return "Alt";
    return null;
  }
  const parts: string[] = [];
  if (event.ctrlKey) parts.push("Ctrl");
  if (event.altKey) parts.push("Alt");
  if (event.shiftKey) parts.push("Shift");
  parts.push(primary);
  return parts.join("+");
}

export function shortcutMatchesEvent(
  shortcut: string,
  event: Pick<KeyboardEvent, "altKey" | "code" | "ctrlKey" | "isComposing" | "key" | "metaKey" | "shiftKey">
): boolean {
  return shortcutFromKeyboardEvent(event) === shortcut;
}

function releasedShortcutPart(event: Pick<KeyboardEvent, "code" | "key">): string | null {
  if (event.code.startsWith("Alt")) return "Alt";
  if (event.code.startsWith("Control")) return "Ctrl";
  if (event.code.startsWith("Shift")) return "Shift";
  if (event.code.startsWith("Meta")) return "Meta";
  return primaryKeyLabel(event);
}

export function previewShortcutReleasedByKeyboardEvent(
  shortcut: string,
  event: Pick<KeyboardEvent, "code" | "isComposing" | "key">
): boolean {
  if (event.isComposing || event.key === "Process") return false;
  const releasedPart = releasedShortcutPart(event);
  return releasedPart !== null && shortcut.split("+").includes(releasedPart);
}

const reservedShortcuts = new Set([
  "Alt+F4",
  "Ctrl+Alt+Delete",
  "Ctrl+Shift+Escape",
  "Ctrl+Space",
  "Shift+Space"
]);
const commonEditingShortcuts = new Set([
  "Ctrl+A", "Ctrl+C", "Ctrl+V", "Ctrl+X", "Ctrl+Z", "Ctrl+Y",
  "Ctrl+F", "Ctrl+G", "Ctrl+H"
]);

function shortcutValidationError(shortcut: string, definition?: ShortcutDefinition): string | null {
  if (!shortcut) return "请选择快捷键";
  const parts = shortcut.split("+");
  const usesControlOrAlt = parts.includes("Ctrl") || parts.includes("Alt");
  const usesFunctionKey = /^(?:Shift\+)?F(?:[2-9]|1[0-2])$/.test(shortcut);
  if (reservedShortcuts.has(shortcut)) return "该组合由系统或输入法保留";
  if (commonEditingShortcuts.has(shortcut) && !(
    shortcut === "Ctrl+Y" && (definition?.id === "redo" || definition?.id === "alternateRedo")
  )) return "该组合会覆盖常用编辑操作";
  if (/^(?:Shift\+)?F(?:[6-9]|10)$/.test(shortcut)) return "该功能键常被日文输入法占用";
  if (definition?.allowModifierOnly && shortcut !== "Alt" && !usesControlOrAlt && !usesFunctionKey) {
    return "单键引导仅允许 Alt；其他按键请使用 Ctrl/Alt 组合";
  }
  if (!definition?.allowModifierOnly && (!usesControlOrAlt && !usesFunctionKey || shortcut === "Alt")) {
    return "请使用 Ctrl/Alt 组合或 F2–F12";
  }
  return null;
}

export function validateShortcutPreferences(
  preferences: ShortcutPreferences
): Partial<Record<string, string>> {
  const errors: Partial<Record<string, string>> = {};
  const owners = new Map<string, string[]>();
  for (const definition of SHORTCUT_DEFINITIONS) {
    const shortcut = preferences[definition.id]?.trim();
    if (!shortcut) {
      errors[definition.id] = "请选择快捷键";
      continue;
    }
    const keys = owners.get(shortcut) ?? [];
    owners.set(shortcut, [...keys, definition.id]);
    const error = shortcutValidationError(shortcut, definition);
    if (error) errors[definition.id] = error;
  }
  if (preferences.linePrefixes !== undefined && (!Array.isArray(preferences.linePrefixes) || preferences.linePrefixes.length > 32)) {
    errors.linePrefixes = "最多保存 32 个行前缀预设";
  } else {
    const ids = new Set<string>();
    for (const prefix of preferences.linePrefixes ?? []) {
      if (!prefix || typeof prefix.id!=="string" || !prefix.id || ids.has(prefix.id)) { errors.linePrefixes="无效或重复的预设 ID"; continue; }
      ids.add(prefix.id);
      const id=`prefix:${prefix.id}`;
      if (typeof prefix.name!=="string" || !prefix.name.trim() || prefix.name.length>80 ||
          typeof prefix.template!=="string" || !prefix.template.trim() || prefix.template.length>80 ||
          /[\r\n\x00-\x1f]/.test(prefix.template) || (prefix.template.match(/\{n\}/g)?.length??0)>1 ||
          !Number.isSafeInteger(prefix.start) || prefix.start<0 || prefix.start>999999 || typeof prefix.shortcut!=="string") {
        errors[id]="填写名称、单行前缀和 0–999999 的起始编号；{n} 最多出现一次"; continue;
      }
      if (!prefix.shortcut) continue;
      owners.set(prefix.shortcut,[...(owners.get(prefix.shortcut)??[]),id]);
      const error=shortcutValidationError(prefix.shortcut);
      if (error) errors[id]=error;
    }
  }
  for (const [shortcut, ids] of owners) {
    if (ids.length < 2) continue;
    for (const id of ids) errors[id] = `与“${SHORTCUT_DEFINITIONS.find((item) => item.id !== id && ids.includes(item.id))?.label ?? shortcut}”冲突`;
  }
  return errors;
}

function browserShortcutStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function loadShortcutPreferences(
  storage?: Pick<Storage, "getItem"> | null
): ShortcutPreferences {
  const resolvedStorage = storage === undefined ? browserShortcutStorage() : storage;
  if (!resolvedStorage) return { ...DEFAULT_SHORTCUT_PREFERENCES };
  try {
    const parsed = JSON.parse(resolvedStorage.getItem(SHORTCUT_STORAGE_KEY) ?? "null") as Partial<ShortcutPreferences> | null;
    const merged = { ...DEFAULT_SHORTCUT_PREFERENCES, ...(parsed ?? {}) };
    // Align complete copies of the previous built-in mapping, preserving custom assignments.
    if (parsed?.editTitle === "F2" && parsed.moveLineUp === "Ctrl+ArrowUp" && parsed.moveLineDown === "Ctrl+ArrowDown") {
      const migrated = { ...merged, editTitle: DEFAULT_SHORTCUT_PREFERENCES.editTitle,
        moveLineUp: DEFAULT_SHORTCUT_PREFERENCES.moveLineUp, moveLineDown: DEFAULT_SHORTCUT_PREFERENCES.moveLineDown };
      if (!Object.keys(validateShortcutPreferences(migrated)).length) Object.assign(merged, migrated);
    }
    // A new command must not invalidate a user's already saved custom binding.
    for (const id of ["nameByNumber", "nameByDate", "toggleDraftTitles", "insertFold", "pasteTxt", "pasteMarkdown", "navigateBack", "navigateForward", "completeDocument", "underline", "strike", "moveLineUp", "moveLineDown", "closeDocumentTab", "nextDocumentTab",
      "previousDocumentTab", "moveWordLeft", "moveWordRight", "selectWordLeft", "selectWordRight", "addTitleFragment",
      "paragraphNote", "collectSideExcerpt", "markDiagnosticMoment", "commandPalette", "focusMode", "openFlow", "toggleSideDraft"] as const) {
      if (parsed?.[id] !== undefined) continue;
      const occupied = new Set(SHORTCUT_DEFINITIONS.filter(item => item.id !== id).map(item => merged[item.id]));
      for (const preset of merged.linePrefixes ?? []) occupied.add(preset.shortcut);
      if (!occupied.has(merged[id])) continue;
      const primary = DEFAULT_SHORTCUT_PREFERENCES[id].split("+").at(-1)!;
      const alternatives = [`Ctrl+Alt+${primary}`, `Ctrl+Alt+Shift+${primary}`,
        ...Array.from("ABCDEFGHIJKLMNOPQRSTUVWXYZ", key => `Ctrl+Alt+Shift+${key}`)];
      merged[id] = alternatives.find(key => !occupied.has(key))!;
    }
    return Object.keys(validateShortcutPreferences(merged)).length === 0
      ? merged
      : { ...DEFAULT_SHORTCUT_PREFERENCES };
  } catch {
    return { ...DEFAULT_SHORTCUT_PREFERENCES };
  }
}

export function persistShortcutPreferences(
  preferences: ShortcutPreferences,
  storage?: Pick<Storage, "setItem"> | null
): void {
  const resolvedStorage = storage === undefined ? browserShortcutStorage() : storage;
  if (!resolvedStorage) return;
  try {
    resolvedStorage.setItem(SHORTCUT_STORAGE_KEY, JSON.stringify(preferences));
  } catch {
    // Storage can be unavailable or full. Keep the in-memory preferences usable.
  }
}

const FOLDER_MOVE_SHORTCUT_STORAGE_PREFIX = `${SHORTCUT_STORAGE_KEY}.folder-moves.`;
export function folderMoveStorageKey(libraryId: string) {
  return FOLDER_MOVE_SHORTCUT_STORAGE_PREFIX + encodeURIComponent(libraryId);
}
const MAX_FOLDER_MOVE_BINDINGS = 256;
const MAX_FOLDER_MOVE_STORAGE_LENGTH = 131_072;
const folderMoveEditingShortcuts = new Set([
  "Ctrl+ArrowLeft", "Ctrl+ArrowRight", "Ctrl+Shift+ArrowLeft", "Ctrl+Shift+ArrowRight",
  "Ctrl+Shift+ArrowUp", "Ctrl+Shift+ArrowDown", "Ctrl+Backspace", "Ctrl+Delete",
  "Ctrl+Home", "Ctrl+End", "Ctrl+Shift+Home", "Ctrl+Shift+End", "Ctrl+Tab", "Ctrl+Shift+Tab",
  "Alt+ArrowLeft", "Alt+ArrowRight", "Alt+Space", "Alt+Escape"
]);

/** Unique within one library; the operation distinguishes ordinary and aggregate membership. */
export function getFolderMoveShortcutId(
  binding: Pick<FolderMoveShortcutBinding, "folderId" | "operation">
): string {
  return `${binding.operation}:${binding.folderId}`;
}

function isFolderMoveBinding(value: unknown, libraryId: string): value is FolderMoveShortcutBinding {
  if (!value || typeof value !== "object") return false;
  const binding = value as Partial<FolderMoveShortcutBinding>;
  return binding.libraryId === libraryId && typeof binding.folderId === "string" &&
    binding.folderId.length > 0 && binding.folderId.length <= 256 &&
    (binding.operation === "library" || binding.operation === "aggregate") &&
    typeof binding.shortcut === "string" && binding.shortcut.length <= 64;
}

/** Invalid or missing targets are retained for explanation in settings, never silently retargeted. */
export function loadFolderMoveShortcutBindings(
  libraryId: string,
  storage?: Pick<Storage, "getItem"> | null
): FolderMoveShortcutBinding[] {
  const resolvedStorage = storage === undefined ? browserShortcutStorage() : storage;
  if (!resolvedStorage || !libraryId) return [];
  try {
    const raw = resolvedStorage.getItem(folderMoveStorageKey(libraryId));
    if (!raw || raw.length > MAX_FOLDER_MOVE_STORAGE_LENGTH) return [];
    const parsed = JSON.parse(raw) as { version?: number; libraryId?: string; bindings?: unknown } | null;
    if (parsed?.version !== 1 || parsed.libraryId !== libraryId || !Array.isArray(parsed.bindings) ||
      parsed.bindings.length > MAX_FOLDER_MOVE_BINDINGS ||
      !parsed.bindings.every(binding => isFolderMoveBinding(binding, libraryId))) return [];
    return parsed.bindings.map(binding => ({
      libraryId, folderId: binding.folderId, operation: binding.operation, shortcut: binding.shortcut
    }));
  } catch {
    return [];
  }
}

export function persistFolderMoveShortcutBindings(
  libraryId: string,
  bindings: readonly FolderMoveShortcutBinding[],
  storage?: Pick<Storage, "setItem"> | null
): void {
  const resolvedStorage = storage === undefined ? browserShortcutStorage() : storage;
  if (!resolvedStorage || !libraryId || bindings.length > MAX_FOLDER_MOVE_BINDINGS ||
    !bindings.every(binding => isFolderMoveBinding(binding, libraryId))) return;
  try {
    resolvedStorage.setItem(folderMoveStorageKey(libraryId),
      JSON.stringify({ version: 1, libraryId, bindings: bindings.map(binding => ({
        libraryId, folderId: binding.folderId, operation: binding.operation, shortcut: binding.shortcut
      })) }));
  } catch {
    // Storage may be unavailable; the current window can keep its chosen bindings.
  }
}

export function validateFolderMoveShortcutBindings(
  bindings: readonly FolderMoveShortcutBinding[],
  preferences: ShortcutPreferences
): Record<string, string> {
  const errors: Record<string, string> = {};
  const owners = new Map<string, FolderMoveShortcutBinding[]>();
  const destinations = new Set<string>();
  for (const binding of bindings) {
    const id = getFolderMoveShortcutId(binding);
    const shortcut = binding.shortcut.trim();
    const sharedError = shortcutValidationError(shortcut);
    const builtin = SHORTCUT_DEFINITIONS.find(definition => preferences[definition.id] === shortcut);
    const primary = shortcut.split("+").at(-1) ?? "";
    const validPrimary = /^[A-Z0-9]$/.test(primary) || /^F(?:[2-9]|1[0-2])$/.test(primary) ||
      /^Arrow(?:Up|Down|Left|Right)$/.test(primary) || Object.values(codeLabels).includes(primary) || primary === "Escape";
    const canonical = /^(?:Ctrl\+)?(?:Alt\+)?(?:Shift\+)?[^+]+$/.test(shortcut);
    if (sharedError) errors[id] = sharedError;
    else if (folderMoveEditingShortcuts.has(shortcut)) errors[id] = "该组合会覆盖常用编辑或导航操作";
    else if (!validPrimary || !canonical) errors[id] = "不支持该快捷键组合，请重新录入";
    else if (builtin) errors[id] = `与“${builtin.label}”冲突`;
    else if (preferences.linePrefixes?.some(prefix=>prefix.shortcut===shortcut)) errors[id]="与行前缀预设快捷键冲突";
    const scope = `${binding.libraryId}:${shortcut}`;
    owners.set(scope, [...(owners.get(scope) ?? []), binding]);
    const destination = `${binding.libraryId}:${id}`;
    if (destinations.has(destination)) errors[id] = "同一目标只能设置一个快捷键";
    destinations.add(destination);
  }
  for (const bindingsWithKey of owners.values()) {
    if (bindingsWithKey.length < 2) continue;
    for (const binding of bindingsWithKey) errors[getFolderMoveShortcutId(binding)] = "与另一个文件夹移动快捷键冲突";
  }
  return errors;
}

/** Call from the existing application key handler; targets must still be checked before moving. */
export function findFolderMoveShortcutBinding(
  event: Parameters<typeof shortcutFromKeyboardEvent>[0],
  bindings: readonly FolderMoveShortcutBinding[],
  preferences: ShortcutPreferences
): FolderMoveShortcutBinding | undefined {
  const shortcut = shortcutFromKeyboardEvent(event);
  if (!shortcut) return undefined;
  const errors = validateFolderMoveShortcutBindings(bindings, preferences);
  return bindings.find(binding => binding.shortcut === shortcut && !errors[getFolderMoveShortcutId(binding)]);
}

export function shortcutToCodeMirrorKey(shortcut: string): string {
  const parts = shortcut.split("+");
  const primary = parts.pop() ?? "";
  const modifiers = parts.map((part) => part === "Ctrl" ? "Ctrl" : part).join("-");
  const codeMirrorPrimary = primary.length === 1 && /[A-Z]/.test(primary)
    ? primary.toLowerCase()
    : primary;
  return modifiers ? `${modifiers}-${codeMirrorPrimary}` : codeMirrorPrimary;
}
