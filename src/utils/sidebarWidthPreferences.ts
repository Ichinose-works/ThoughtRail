export const SIDEBAR_WIDTH_STORAGE_KEY = "thoughtrail.sidebar-width.default.v1";
export const DEFAULT_SIDEBAR_WIDTH = 276;
export const MIN_SIDEBAR_WIDTH = 220;
export const MAX_SIDEBAR_WIDTH = 480;

export function normalizeSidebarWidth(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return DEFAULT_SIDEBAR_WIDTH;
  }
  return Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, Math.round(value)));
}

export function loadSidebarWidth(storage?: Pick<Storage, "getItem">): number {
  const target = storage ?? (typeof localStorage === "undefined" ? null : localStorage);
  if (!target) return DEFAULT_SIDEBAR_WIDTH;
  try {
    const raw = target.getItem(SIDEBAR_WIDTH_STORAGE_KEY);
    if (raw === null) return DEFAULT_SIDEBAR_WIDTH;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed < MIN_SIDEBAR_WIDTH || parsed > MAX_SIDEBAR_WIDTH) {
      return DEFAULT_SIDEBAR_WIDTH;
    }
    return normalizeSidebarWidth(parsed);
  } catch {
    return DEFAULT_SIDEBAR_WIDTH;
  }
}

export function persistSidebarWidth(
  width: number,
  storage?: Pick<Storage, "setItem">
): number {
  const normalized = normalizeSidebarWidth(width);
  const target = storage ?? (typeof localStorage === "undefined" ? null : localStorage);
  if (!target) return normalized;
  try {
    target.setItem(SIDEBAR_WIDTH_STORAGE_KEY, String(normalized));
  } catch {
    // A blocked or full storage area must not break the window layout.
  }
  return normalized;
}
