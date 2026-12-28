import type { ViewMode } from "../types";
import type { EditorDisplayPreferences } from "./editorDisplayPreferences";

export interface StartupWindowOptions {
  newDocument?: boolean;
  mode?: "single" | "quick" | "flow" | null;
  sidebar?: "show" | "hide" | null;
  folderPath?: string | null;
}
export function startupPresentation(
  options: StartupWindowOptions,
  inherited: { sidebarHidden: boolean; viewMode: ViewMode; display: EditorDisplayPreferences },
  creating: boolean
) {
  const mode = creating && options.mode === "flow" ? "quick" : options.mode;
  return {
    sidebarHidden: options.sidebar ? options.sidebar === "hide" : inherited.sidebarHidden,
    viewMode: (mode ? mode === "flow" ? "flow" : "single" : creating ? "single" : inherited.viewMode) as ViewMode,
    display: mode ? { ...inherited.display, quickIdeaMode: mode === "quick" } : inherited.display
  };
}
