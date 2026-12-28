export interface SearchPanelPosition { left: number; top: number }
export interface SearchPanelSize { width: number; height: number }

export const SEARCH_PANEL_POSITION_KEY = "thoughtrail.search-panel-position.v1";
export const STATISTICS_PANEL_POSITION_KEY = "thoughtrail.statistics-panel-position.v1";

export function parseSearchPanelPosition(raw: string | null): SearchPanelPosition | null {
  if (!raw || raw.length > 256) return null;
  try {
    const value = JSON.parse(raw);
    return value?.version === 1 && [value.left, value.top].every(
      (coordinate) => typeof coordinate === "number" && Number.isFinite(coordinate) &&
        coordinate >= 0 && coordinate <= 1_000_000
    ) ? { left: value.left, top: value.top } : null;
  } catch { return null; }
}

export function clampSearchPanelPosition(
  position: SearchPanelPosition, panel: SearchPanelSize, viewport: SearchPanelSize
): SearchPanelPosition {
  const padding = 8;
  return {
    left: Math.max(padding, Math.min(position.left, viewport.width - panel.width - padding)),
    top: Math.max(padding, Math.min(position.top, viewport.height - panel.height - padding))
  };
}

// Window-owned memory also survives React remounts and library/preview changes when storage fails.
// sessionStorage is isolated between live WebViews; no shared localStorage or storage subscription.
const positions = new WeakMap<Window, Map<string, SearchPanelPosition | null>>();
export function loadSearchPanelPosition(owner: Window, key = SEARCH_PANEL_POSITION_KEY): SearchPanelPosition | null {
  if (!positions.has(owner)) positions.set(owner, new Map());
  const owned = positions.get(owner)!;
  if (!owned.has(key)) {
    let position: SearchPanelPosition | null = null;
    try { position = parseSearchPanelPosition(owner.sessionStorage.getItem(key)); }
    catch { /* A blocked store must not block search. */ }
    owned.set(key, position);
  }
  return owned.get(key) ?? null;
}

export function saveSearchPanelPosition(owner: Window, position: SearchPanelPosition, key = SEARCH_PANEL_POSITION_KEY): void {
  if (!positions.has(owner)) positions.set(owner, new Map());
  positions.get(owner)!.set(key, position);
  try { owner.sessionStorage.setItem(key, JSON.stringify({ version: 1, ...position })); }
  catch { /* Keep the in-memory position for this window. */ }
}
