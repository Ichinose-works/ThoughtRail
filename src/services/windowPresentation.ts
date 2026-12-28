import {
  availableMonitors, currentMonitor, primaryMonitor, getCurrentWindow,
  LogicalSize, PhysicalPosition, PhysicalSize, type Monitor
} from "@tauri-apps/api/window";
import {
  WINDOW_SIZE_PREFERENCES_KEY, loadWindowSizePreference, persistWindowSizePreference,
  windowPreferenceStorage, isRememberableWindowPlacement, minimumSizeForMonitor,
  resolveWindowPlacement, type RememberedMonitor, type RememberedWindowPlacement,
  type RememberedWindowSize, type PreferenceStorage
} from "../utils/windowSizePreferences";

export function monitorPreference(monitor: Monitor): RememberedMonitor {
  return { name: monitor.name, scaleFactor: monitor.scaleFactor, workArea: {
    ...monitor.workArea.position, width: monitor.workArea.size.width, height: monitor.workArea.size.height
  } };
}

async function normalState() {
  const appWindow = getCurrentWindow();
  const [maximized, minimized, fullscreen] = await Promise.all([
    appWindow.isMaximized(), appWindow.isMinimized(), appWindow.isFullscreen()
  ]);
  return !maximized && !minimized && !fullscreen;
}

export async function readNormalPlacement(): Promise<RememberedWindowPlacement | null> {
  const appWindow = getCurrentWindow();
  if (!(await normalState())) return null;
  const [position, inner, outer, scale, monitor] = await Promise.all([
    appWindow.outerPosition(), appWindow.innerSize(), appWindow.outerSize(),
    appWindow.scaleFactor(), currentMonitor()
  ]);
  if (!monitor || !Number.isFinite(scale) || scale <= 0 || scale !== monitor.scaleFactor) return null;
  // Reject a snapshot spanning a native move, DPI or presentation transition.
  const [stillNormal, afterPosition, afterSize, afterScale] = await Promise.all([
    normalState(), appWindow.outerPosition(), appWindow.innerSize(), appWindow.scaleFactor()
  ]);
  if (!stillNormal || afterPosition.x !== position.x || afterPosition.y !== position.y ||
      afterSize.width !== inner.width || afterSize.height !== inner.height || afterScale !== scale) return null;
  const placement: RememberedWindowPlacement = {
    version: 2, width: inner.width / scale, height: inner.height / scale,
    position: { x: position.x, y: position.y }, monitor: monitorPreference(monitor),
    frame: { width: (outer.width - inner.width) / scale, height: (outer.height - inner.height) / scale }
  };
  return isRememberableWindowPlacement(placement) ? placement : null;
}

export interface WindowMemoryPort {
  label: string;
  readNormal(): Promise<RememberedWindowPlacement | null>;
  restore(preference: ReturnType<typeof loadWindowSizePreference>, frame: RememberedWindowSize, restoreSession?: boolean): Promise<void>;
}

const nativePort = (): WindowMemoryPort => ({
  label: getCurrentWindow().label,
  readNormal: readNormalPlacement,
  async restore(preference, frame, restoreSession) {
    if (!(await normalState())) return;
    const readPlacement = async () => {
      const [monitors, primary] = await Promise.all([
        availableMonitors().catch(() => []), primaryMonitor().catch(() => null)
      ]);
      return resolveWindowPlacement(preference, monitors.map(monitorPreference),
        primary ? monitorPreference(primary) : null, frame, undefined, restoreSession);
    };
    let placement = await readPlacement();
    // Windows can briefly report no monitors while the desktop is coming back.
    if (!placement && restoreSession) {
      for (const delay of [150, 400]) {
        await new Promise(resolve => setTimeout(resolve, delay));
        placement = await readPlacement();
        if (placement) break;
      }
    }
    if (!placement || !(await normalState())) return;
    const appWindow = getCurrentWindow();
    const minimum = minimumSizeForMonitor(placement.monitor, frame);
    const scale = placement.monitor.scaleFactor;
    await appWindow.setMinSize(new LogicalSize(minimum.width, minimum.height));
    await appWindow.setPosition(new PhysicalPosition(placement.position.x, placement.position.y));
    await appWindow.setSize(new PhysicalSize(Math.round(placement.width * scale), Math.round(placement.height * scale)));
  }
});

/** One session per native WebView, surviving StrictMode and library remounts.
 * Live geometry stays local; only the protected final close commits the shared preference. */
export class WindowSizeMemorySession {
  private initialized: Promise<void> | null = null;
  private lastNormal: RememberedWindowPlacement | null = null;
  private sampling: Promise<unknown> = Promise.resolve();
  private revision = 0;

  constructor(private readonly port: WindowMemoryPort,
    private readonly storage: PreferenceStorage | null = windowPreferenceStorage()) {}

  initialize(recovery?: RememberedWindowPlacement): Promise<void> {
    this.initialized ??= (async () => {
      try {
        this.lastNormal = await this.port.readNormal().catch(() => null) ?? recovery ?? null;
        if (recovery || this.port.label === "main") {
          const frame = this.lastNormal?.frame ?? recovery?.frame ?? { width: 16, height: 39 };
          if (recovery) await this.port.restore(recovery, frame, true);
          else await this.port.restore(loadWindowSizePreference(this.storage), frame);
          this.lastNormal = await this.port.readNormal().catch(() => null) ?? recovery ?? this.lastNormal;
        }
      } catch { /* preferences never block startup or the editor */ }
    })();
    return this.initialized;
  }

  changed() { this.revision += 1; }

  async capture(): Promise<RememberedWindowPlacement | null> {
    await this.initialize();
    const sample = async () => {
      const revision = this.revision;
      try {
        const placement = await this.port.readNormal();
        if (placement && revision === this.revision) this.lastNormal = placement;
      } catch { /* keep this window's last valid normal bounds */ }
      return this.lastNormal;
    };
    const next = this.sampling.then(sample, sample);
    this.sampling = next;
    return next;
  }

  async closeWindow(destroy: () => Promise<void>): Promise<void> {
    const close = async () => {
      const placement = await this.capture();
      let previous: string | null | undefined;
      let written: string | null = null;
      try { previous = this.storage?.getItem(WINDOW_SIZE_PREFERENCES_KEY) ?? null; } catch { /* unavailable */ }
      if (placement && persistWindowSizePreference(placement, this.storage)) {
        try { written = this.storage?.getItem(WINDOW_SIZE_PREFERENCES_KEY) ?? null; } catch { /* unavailable */ }
      }
      try { await destroy(); }
      catch (error) {
        try {
          if (previous !== undefined && written && this.storage?.getItem(WINDOW_SIZE_PREFERENCES_KEY) === written) {
            if (previous === null) this.storage.removeItem?.(WINDOW_SIZE_PREFERENCES_KEY);
            else this.storage.setItem(WINDOW_SIZE_PREFERENCES_KEY, previous);
          }
        } catch { /* best effort rollback of a failed close */ }
        throw error;
      }
    };
    let started = false;
    try {
      if (typeof navigator !== "undefined" && navigator.locks?.request) {
        await navigator.locks.request(`${WINDOW_SIZE_PREFERENCES_KEY}:close`, async () => {
          started = true;
          await close();
        });
        return;
      }
    } catch (error) { if (started) throw error; }
    await close();
  }
}

const sessions = new WeakMap<Window, WindowSizeMemorySession>();
export function currentWindowSizeSession() {
  let session = sessions.get(window);
  if (!session) { session = new WindowSizeMemorySession(nativePort()); sessions.set(window, session); }
  return session;
}

export async function workspaceWindowPlacement() {
  const preference = await currentWindowSizeSession().capture() ?? loadWindowSizePreference();
  const [monitors, primary, monitor, position] = await Promise.all([
    availableMonitors(), primaryMonitor(), currentMonitor(), getCurrentWindow().outerPosition()
  ]);
  const at = await getCurrentWindow().isMinimized();
  const parent = (at || !monitor) && isRememberableWindowPlacement(preference)
    ? { monitor: preference.monitor, position: preference.position }
    : monitor ? { monitor: monitorPreference(monitor), position } : undefined;
  return resolveWindowPlacement(preference, monitors.map(monitorPreference),
    primary ? monitorPreference(primary) : null,
    isRememberableWindowPlacement(preference) ? preference.frame : { width: 16, height: 39 },
    parent && monitors.some(item => item.workArea.position.x === parent.monitor.workArea.x && item.workArea.position.y === parent.monitor.workArea.y) ? parent : undefined);
}
