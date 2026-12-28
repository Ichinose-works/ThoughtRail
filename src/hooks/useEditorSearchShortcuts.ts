import { useEffect, useRef } from "react";
import { EDITOR_SEARCH_EVENT, dispatchEditorSearchRequest, editorSearchActionFromKeyboardEvent,
  editorSearchRequestDetail, focusedSideSearchId, type EditorSearchAction } from "../utils/editorSearch";

export function useEditorSearchShortcuts(options: {
  active: boolean;
  flow: boolean;
  blocked?: () => boolean;
  onFlowSearch: (action: EditorSearchAction) => void;
}) {
  const current = useRef(options);
  current.current = options;
  useEffect(() => {
    const available = () => current.current.active && !current.current.blocked?.() &&
      !document.querySelector('[role="dialog"][aria-modal="true"]');
    function handleKey(event: KeyboardEvent) {
      const action = editorSearchActionFromKeyboardEvent(event);
      if (!action || !available()) return;
      event.preventDefault();
      event.stopPropagation();
      const sideId = focusedSideSearchId(event.target);
      if (current.current.flow && !sideId) current.current.onFlowSearch(action);
      else dispatchEditorSearchRequest(action,window,sideId);
    }
    function handleRequest(event: Event) {
      const request = editorSearchRequestDetail(event);
      if (request && !request.documentId && available() && current.current.flow) current.current.onFlowSearch(request.action);
    }
    window.addEventListener("keydown", handleKey, true);
    window.addEventListener(EDITOR_SEARCH_EVENT, handleRequest);
    return () => {
      window.removeEventListener("keydown", handleKey, true);
      window.removeEventListener(EDITOR_SEARCH_EVENT, handleRequest);
    };
  }, []);
}
