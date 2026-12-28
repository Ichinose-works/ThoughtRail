import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { TrashUndoToast, trashUndoMessage } from "./TrashUndoToast";

describe("TrashUndoToast", () => {
  it("uses a concise title for one item and a count for a batch", () => {
    expect(trashUndoMessage(["河流改道"])).toBe("「河流改道」已移入回收站");
    expect(trashUndoMessage(["甲", "乙"])).toBe("2 篇文档已移入回收站");
  });

  it("offers a single lightweight undo action", () => {
    const markup = renderToStaticMarkup(
      <TrashUndoToast titles={["河流改道"]} busy={false} onUndo={vi.fn()} onDismiss={vi.fn()} />
    );
    expect(markup).toContain("撤销");
    expect(markup).not.toContain('role="dialog"');
  });

  it("can describe another reversible sidebar action without becoming a modal", () => {
    const markup = renderToStaticMarkup(
      <TrashUndoToast
        message="已移动「河流改道」 · 侧栏 Ctrl+Z 可撤销"
        busy={false}
        onUndo={vi.fn()}
        onDismiss={vi.fn()}
      />
    );
    expect(markup).toContain("侧栏 Ctrl+Z 可撤销");
    expect(markup).toContain('role="status"');
  });

  it("can expose redo as the same lightweight non-modal action", () => {
    const markup = renderToStaticMarkup(
      <TrashUndoToast
        message="已撤销移动 · 侧栏 Ctrl+Y 可重做"
        actionLabel="重做"
        busy={false}
        onUndo={vi.fn()}
        onDismiss={vi.fn()}
      />
    );
    expect(markup).toContain("Ctrl+Y 可重做");
    expect(markup).toContain("重做");
  });
});
