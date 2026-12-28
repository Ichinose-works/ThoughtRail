// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { useSideDraftLayout } from "../hooks/useSideDraftLayout";
import { SidebarResizeHandle } from "./SidebarResizeHandle";

describe("SidebarResizeHandle", () => {
  it("exposes the safe width range and discoverable reset hint", () => {
    const markup = renderToStaticMarkup(
      <SidebarResizeHandle width={320} onChange={vi.fn()} onCommit={vi.fn()} />
    );

    expect(markup).toContain('role="separator"');
    expect(markup).toContain('aria-label="调整侧栏宽度"');
    expect(markup).toContain('aria-valuemin="220"');
    expect(markup).toContain('aria-valuemax="480"');
    expect(markup).toContain('aria-valuenow="320"');
    expect(markup).toContain("双击恢复默认");
  });

  it("reserves room for both editors during drags, keyboard resizing, manual directory toggles and viewport changes", () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("innerWidth", 1100);
    const host = document.createElement("div");
    const root = createRoot(host);
    function Workspace({ leftHidden }: { leftHidden: boolean }) {
      const layout = useSideDraftLayout(true, leftHidden, 276);
      return <div className={layout.className} data-left-width={layout.leftWidth}>
        <SidebarResizeHandle side="right" minWidth={layout.minWidth} maxWidth={layout.maxWidth}
          width={layout.width} onChange={layout.setWidth} />
      </div>;
    }
    const render = (leftHidden: boolean) => act(() => root.render(<Workspace leftHidden={leftHidden} />));
    try {
      render(false);
      const grip = host.querySelector<HTMLElement>('[role="separator"]')!;
      const width = () => Number(grip.getAttribute("aria-valuenow"));
      const directoryVisible = () => !grip.parentElement!.classList.contains("app-shell--sidebar-hidden");
      grip.setPointerCapture = vi.fn();
      grip.releasePointerCapture = vi.fn();
      const pointer = (type: string, x: number) => act(() => {
        const event = new MouseEvent(type, { bubbles: true, button: 0, clientX: x });
        Object.defineProperty(event, "pointerId", { value: 1 });
        grip.dispatchEvent(event);
      });
      const resize = (next: number) => act(() => {
        vi.stubGlobal("innerWidth", next);
        window.dispatchEvent(new Event("resize"));
      });

      pointer("pointerdown", 750);
      pointer("pointermove", 0);
      expect(width()).toBe(484);
      expect(directoryVisible()).toBe(true);
      pointer("pointerup", 0);
      act(() => { grip.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "ArrowRight" })); });
      expect(width()).toBe(476);
      render(true);
      expect(grip.getAttribute("aria-valuemax")).toBe("760");
      expect(directoryVisible()).toBe(false);
      pointer("pointerdown", 624);
      pointer("pointermove", 0);
      pointer("pointerup", 0);
      expect(width()).toBe(760);
      render(false);
      expect(width()).toBe(484);
      expect(directoryVisible()).toBe(true);

      resize(475);
      expect(directoryVisible()).toBe(true);
      const leftWidth = Number(grip.parentElement!.dataset.leftWidth);
      expect(leftWidth).toBe(158);
      expect(width()).toBe(158);
      expect(475 - leftWidth - width()).toBe(159);
      resize(1100);
      render(true);
      expect(width()).toBe(760);
    } finally {
      act(() => root.unmount());
      vi.unstubAllGlobals();
    }
  });
});
