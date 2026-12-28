export interface RememberedWindowSize {
  width: number;
  height: number;
}

export interface ScreenPoint { x: number; y: number }
export interface ScreenRect extends ScreenPoint, RememberedWindowSize {}
export interface RememberedMonitor {
  name: string | null;
  scaleFactor: number;
  workArea: ScreenRect;
}
export interface RememberedWindowPlacement extends RememberedWindowSize {
  version: 2;
  position: ScreenPoint;
  monitor: RememberedMonitor;
  // Logical decoration extent: outer size minus client size.
  frame: RememberedWindowSize;
}
export type WindowPreference = RememberedWindowSize | RememberedWindowPlacement;

export interface WindowPresentationState {
  maximized: boolean;
  minimized: boolean;
  fullscreen: boolean;
}

export interface PreferenceStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export const WINDOW_SIZE_PREFERENCES_KEY = "thoughtrail.window-size.v1";
export const DEFAULT_WINDOW_SIZE: Readonly<RememberedWindowSize> = {
  width: 1400,
  height: 900
};
export const MINIMUM_WINDOW_SIZE: Readonly<RememberedWindowSize> = {
  width: 960,
  height: 640
};

const MAXIMUM_WINDOW_SIZE: Readonly<RememberedWindowSize> = {
  width: 7680,
  height: 4320
};

export function windowPreferenceStorage(): PreferenceStorage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function finiteDimension(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export function isRememberableWindowSize(
  size: Partial<RememberedWindowSize> | null | undefined
): size is RememberedWindowSize {
  return Boolean(
    size &&
    finiteDimension(size.width) &&
    finiteDimension(size.height) &&
    size.width >= MINIMUM_WINDOW_SIZE.width &&
    size.height >= MINIMUM_WINDOW_SIZE.height &&
    size.width <= MAXIMUM_WINDOW_SIZE.width &&
    size.height <= MAXIMUM_WINDOW_SIZE.height
  );
}

export function canRememberWindowSize(
  size: Partial<RememberedWindowSize> | null | undefined,
  state: WindowPresentationState
): size is RememberedWindowSize {
  return !state.maximized && !state.minimized && !state.fullscreen &&
    isRememberableWindowSize(size);
}

export function parseWindowSizePreference(raw: string | null): WindowPreference {
  if (!raw || raw.length > 4096) return { ...DEFAULT_WINDOW_SIZE };
  try {
    const candidate = JSON.parse(raw);
    if (candidate && "version" in Object(candidate)) {
      return isRememberableWindowPlacement(candidate) ? candidate : { ...DEFAULT_WINDOW_SIZE };
    }
    return isRememberableWindowSize(candidate)
      ? { width: Math.round(candidate.width), height: Math.round(candidate.height) }
      : { ...DEFAULT_WINDOW_SIZE };
  } catch {
    return { ...DEFAULT_WINDOW_SIZE };
  }
}

export function loadWindowSizePreference(
  storage: PreferenceStorage | null = windowPreferenceStorage()
): WindowPreference {
  if (!storage) return { ...DEFAULT_WINDOW_SIZE };
  try {
    return parseWindowSizePreference(storage.getItem(WINDOW_SIZE_PREFERENCES_KEY));
  } catch {
    return { ...DEFAULT_WINDOW_SIZE };
  }
}

export function persistWindowSizePreference(
  size: WindowPreference,
  storage: PreferenceStorage | null = windowPreferenceStorage()
): boolean {
  if (!storage) return false;
  if ("version" in size) {
    if (!isRememberableWindowPlacement(size)) return false;
    try { storage.setItem(WINDOW_SIZE_PREFERENCES_KEY, JSON.stringify(size)); return true; }
    catch { return false; }
  }
  if (!isRememberableWindowSize(size)) return false;
  try {
    storage.setItem(WINDOW_SIZE_PREFERENCES_KEY, JSON.stringify({
      width: Math.round(size.width),
      height: Math.round(size.height)
    }));
    return true;
  } catch {
    return false;
  }
}

function coordinate(value: unknown): value is number {
  return finiteDimension(value) && Math.abs(value) <= 1_000_000;
}

export function isRememberedMonitor(value: unknown): value is RememberedMonitor {
  const monitor = value as RememberedMonitor | null;
  return Boolean(monitor && (monitor.name === null ||
    (typeof monitor.name === "string" && monitor.name.length <= 256)) &&
    finiteDimension(monitor.scaleFactor) && monitor.scaleFactor >= 0.25 && monitor.scaleFactor <= 8 &&
    monitor.workArea && coordinate(monitor.workArea.x) && coordinate(monitor.workArea.y) &&
    finiteDimension(monitor.workArea.width) && monitor.workArea.width > 0 && monitor.workArea.width <= 131072 &&
    finiteDimension(monitor.workArea.height) && monitor.workArea.height > 0 && monitor.workArea.height <= 131072);
}

export function isRememberableWindowPlacement(value: unknown): value is RememberedWindowPlacement {
  const placement = value as RememberedWindowPlacement | null;
  if (!placement || placement.version !== 2 || !isRememberedMonitor(placement.monitor) ||
      !placement.position || !coordinate(placement.position.x) || !coordinate(placement.position.y) ||
      !placement.frame || !finiteDimension(placement.frame.width) || !finiteDimension(placement.frame.height) ||
      placement.frame.width < 0 || placement.frame.height < 0 ||
      placement.frame.width > 256 || placement.frame.height > 256) return false;
  const minimum = minimumSizeForMonitor(placement.monitor, placement.frame);
  return finiteDimension(placement.width) && finiteDimension(placement.height) &&
    placement.width >= minimum.width - 1 && placement.height >= minimum.height - 1 &&
    placement.width <= MAXIMUM_WINDOW_SIZE.width && placement.height <= MAXIMUM_WINDOW_SIZE.height;
}

export function minimumSizeForMonitor(monitor: RememberedMonitor, frame: RememberedWindowSize) {
  return {
    width: Math.max(1, Math.min(MINIMUM_WINDOW_SIZE.width, Math.floor(monitor.workArea.width / monitor.scaleFactor - frame.width))),
    height: Math.max(1, Math.min(MINIMUM_WINDOW_SIZE.height, Math.floor(monitor.workArea.height / monitor.scaleFactor - frame.height)))
  };
}

function sameWorkArea(a: RememberedMonitor, b: RememberedMonitor) {
  return a.workArea.x === b.workArea.x && a.workArea.y === b.workArea.y &&
    a.workArea.width === b.workArea.width && a.workArea.height === b.workArea.height;
}

function sameMonitor(a: RememberedMonitor, b: RememberedMonitor) {
  return a.name !== null && b.name !== null ? a.name === b.name : sameWorkArea(a, b);
}

function overlapsMonitor(position: ScreenPoint, size: RememberedWindowSize, monitor: RememberedMonitor) {
  const area = monitor.workArea;
  return position.x < area.x + area.width && position.x + size.width > area.x &&
    position.y < area.y + area.height && position.y + size.height > area.y;
}

/** Resolve physical position and logical client size together. Never divide a global
 * desktop coordinate by a monitor's DPI: mixed-DPI desktops have independent origins. */
export function resolveWindowPlacement(
  preference: WindowPreference,
  monitors: readonly RememberedMonitor[],
  primary: RememberedMonitor | null,
  frame: RememberedWindowSize,
  parent?: { position: ScreenPoint; monitor: RememberedMonitor },
  restoreSession = false
): RememberedWindowPlacement | null {
  const available = monitors.filter(isRememberedMonitor);
  const fallback = (primary && isRememberedMonitor(primary) ? primary : available[0]) ?? null;
  if (!fallback) return null;
  const saved = isRememberableWindowPlacement(preference) ? preference : null;
  const savedMonitor = saved && (available.find((item) => sameMonitor(item, saved.monitor)) ??
    (restoreSession ? available.find((item) => sameWorkArea(item, saved.monitor)) : undefined));
  let monitor = parent?.monitor ?? savedMonitor ?? fallback;
  let position: ScreenPoint | null = null;
  if (parent) {
    position = { x: parent.position.x + 32 * monitor.scaleFactor, y: parent.position.y + 32 * monitor.scaleFactor };
  } else if (saved && savedMonitor) {
    position = {
      x: monitor.workArea.x + (saved.position.x - saved.monitor.workArea.x) * monitor.scaleFactor / saved.monitor.scaleFactor,
      y: monitor.workArea.y + (saved.position.y - saved.monitor.workArea.y) * monitor.scaleFactor / saved.monitor.scaleFactor
    };
    if (!overlapsMonitor(position, {
      width: (preference.width + frame.width) * monitor.scaleFactor,
      height: (preference.height + frame.height) * monitor.scaleFactor
    }, monitor)) {
      if (!restoreSession) monitor = fallback;
      position = null;
    }
  }
  const availableSize = {
    width: monitor.workArea.width / monitor.scaleFactor - frame.width,
    height: monitor.workArea.height / monitor.scaleFactor - frame.height
  };
  const size = clampWindowSizeToWorkArea(preference, availableSize);
  const outerWidth = Math.ceil((size.width + frame.width) * monitor.scaleFactor);
  const outerHeight = Math.ceil((size.height + frame.height) * monitor.scaleFactor);
  const area = monitor.workArea;
  const resizedScreen = saved && savedMonitor && (
    Math.abs(area.width / monitor.scaleFactor - saved.monitor.workArea.width / saved.monitor.scaleFactor) > 1 ||
    Math.abs(area.height / monitor.scaleFactor - saved.monitor.workArea.height / saved.monitor.scaleFactor) > 1
  );
  if (restoreSession && saved && !parent && (!savedMonitor || resizedScreen)) {
    // Each window keeps its share of the available travel when the monitor
    // disappears or returns with a different desktop resolution.
    const previous = saved.monitor.workArea;
    const scale = saved.monitor.scaleFactor;
    const oldWidth = Math.ceil((saved.width + saved.frame.width) * scale);
    const oldHeight = Math.ceil((saved.height + saved.frame.height) * scale);
    if (overlapsMonitor(saved.position, {width: oldWidth, height: oldHeight}, saved.monitor)) {
      const left = (saved.position.x - previous.x) / Math.max(1, previous.width - oldWidth);
      const top = (saved.position.y - previous.y) / Math.max(1, previous.height - oldHeight);
      position = {
        x: area.x + left * Math.max(0, area.width - outerWidth),
        y: area.y + top * Math.max(0, area.height - outerHeight)
      };
    }
  }
  if (parent && position) {
    const step = Math.round(32 * monitor.scaleFactor);
    if (position.y + outerHeight > area.y + area.height) position.y = parent.position.y - step;
    if (position.x + outerWidth > area.x + area.width) position.x = parent.position.x - step;
  }
  position ??= { x: area.x + (area.width - outerWidth) / 2, y: area.y + (area.height - outerHeight) / 2 };
  return {
    version: 2, ...size, frame, monitor,
    position: {
      x: Math.round(Math.max(area.x, Math.min(position.x, area.x + area.width - outerWidth))),
      y: Math.round(Math.max(area.y, Math.min(position.y, area.y + area.height - outerHeight)))
    }
  };
}

export function clampWindowSizeToWorkArea(
  size: RememberedWindowSize,
  workArea: RememberedWindowSize | null | undefined
): RememberedWindowSize {
  if (!workArea || !finiteDimension(workArea.width) || !finiteDimension(workArea.height)) {
    return { width: Math.round(size.width), height: Math.round(size.height) };
  }
  const availableWidth = Math.max(1, Math.floor(workArea.width));
  const availableHeight = Math.max(1, Math.floor(workArea.height));
  const minimumWidth = Math.min(MINIMUM_WINDOW_SIZE.width, availableWidth);
  const minimumHeight = Math.min(MINIMUM_WINDOW_SIZE.height, availableHeight);
  return {
    width: Math.max(minimumWidth, Math.min(Math.round(size.width), availableWidth)),
    height: Math.max(minimumHeight, Math.min(Math.round(size.height), availableHeight))
  };
}
