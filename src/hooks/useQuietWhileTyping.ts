import { useEffect } from "react";

/** Lets the toolbar and the word count step back while the writer types; moving the pointer brings it forward again. */
export function useQuietWhileTyping(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    const quiet = (on: boolean) => { for (const bar of document.querySelectorAll(".workspace-toolbar, .panel-toggle, .workspace .statusbar--quick")) bar.toggleAttribute("data-quiet", on); };
    const typed = (event: Event) => {
      if (event.target instanceof Element && event.target.closest(".workspace .cm-content")) quiet(true);
    };
    const moved = (event: PointerEvent) => { if (event.movementX || event.movementY) quiet(false); };
    const left = () => quiet(false);
    window.addEventListener("input", typed);
    window.addEventListener("pointermove", moved);
    window.addEventListener("blur", left);
    return () => {
      left();
      window.removeEventListener("input", typed);
      window.removeEventListener("pointermove", moved);
      window.removeEventListener("blur", left);
    };
  }, [enabled]);
}
