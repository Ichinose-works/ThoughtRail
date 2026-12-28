import { useLayoutEffect, useMemo, useState, useSyncExternalStore, type SetStateAction } from "react";
import { defaultSidebarExpansion, SidebarExpansionSession, type SidebarExpansionSnapshot, type SidebarExpansionViews } from "../utils/sidebarExpansionPreferences";

export function useSidebarExpansion(
  suppliedSession: SidebarExpansionSession | undefined,
  views: SidebarExpansionViews,
  activeFolderId: string,
  ready: boolean
) {
  const [localSession] = useState(() => new SidebarExpansionSession(null));
  const session = suppliedSession ?? localSession;
  const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  // StrictMode can render again before the first layout effect initializes the
  // session. Keep that fallback stable so the presence hook can settle.
  const state = useMemo(() => snapshot ?? defaultSidebarExpansion(views, activeFolderId),
    [snapshot, views.folders, views.documents, views.aggregate, activeFolderId]);
  useLayoutEffect(() => {
    if (ready) session.reconcile(views, activeFolderId);
  }, [session, ready, views.folders, views.documents, views.aggregate, activeFolderId]);

  const setters = useMemo(() => {
    const setGroup = (key: "folders" | "aggregateFolders" | "tags" | "documentGroups") =>
      (action: SetStateAction<Set<string>>) => session.update((current) => ({
        ...current, [key]: [...(typeof action === "function" ? action(new Set(current[key])) : action)]
      }));
    const setFlag = (key: "aggregateRoot" | "recent") =>
      (action: SetStateAction<boolean>) => session.update((current: SidebarExpansionSnapshot) => ({
        ...current, [key]: typeof action === "function" ? action(current[key]) : action
      }));
    return {
      setExpandedFolderIds: setGroup("folders"),
      setExpandedAggregateFolderIds: setGroup("aggregateFolders"),
      setExpandedTagViewIds: setGroup("tags"),
      setExpandedDocumentGroups: setGroup("documentGroups"),
      setAggregateRootExpanded: setFlag("aggregateRoot"),
      setRecentExpanded: setFlag("recent")
    };
  }, [session]);
  const groups = useMemo(() => ({
    expandedFolderIds: new Set(state.folders),
    expandedAggregateFolderIds: new Set(state.aggregateFolders),
    expandedTagViewIds: new Set(state.tags),
    expandedDocumentGroups: new Set(state.documentGroups)
  }), [state]);
  return {
    ...setters,
    ...groups,
    aggregateRootExpanded: state.aggregateRoot,
    recentExpanded: state.recent
  };
}
