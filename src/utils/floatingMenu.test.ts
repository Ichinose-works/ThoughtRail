import { describe, expect, it } from "vitest";
import { maxSubmenuWidth, placeViewportAwareSubmenu } from "./floatingMenu";

describe("placeViewportAwareSubmenu", () => {
  it("opens to the right and aligns downward when space is available", () => {
    expect(placeViewportAwareSubmenu(
      { left: 100, right: 300, top: 120, bottom: 151 },
      { width: 220, height: 240 },
      { width: 1200, height: 800 }
    )).toEqual({ left: 304, top: 120, horizontal: "right", vertical: "down" });
  });

  it("flips left and upward near the lower-right viewport edge", () => {
    expect(placeViewportAwareSubmenu(
      { left: 900, right: 1100, top: 700, bottom: 731 },
      { width: 220, height: 320 },
      { width: 1200, height: 800 }
    )).toEqual({ left: 676, top: 411, horizontal: "left", vertical: "up" });
  });

  it("clamps an oversized menu inside a narrow viewport", () => {
    expect(placeViewportAwareSubmenu(
      { left: 5, right: 205, top: 5, bottom: 36 },
      { width: 500, height: 900 },
      { width: 240, height: 320 }
    )).toEqual({ left: 8, top: 8, horizontal: "right", vertical: "down" });
  });

  it("continues left from an open submenu even if the grandparent occupies an otherwise free right side", () => {
    const parent = { left: 129, right: 361, top: 12, bottom: 208 };
    const viewport = { width: 580, height: 290 };
    const width = Math.min(232, maxSubmenuWidth(parent, "left", viewport.width));
    const placed = placeViewportAwareSubmenu(
      { left: 135, right: 355, top: 70, bottom: 100 }, { width, height: 274 }, viewport, 4, 8, "left"
    );
    expect(placed.horizontal).toBe("left");
    expect(placed.left + width).toBeLessThanOrEqual(parent.right - 44);
  });

  it.each(["left", "right"] as const)("keeps each parent trigger reachable at the %s edge", horizontal => {
    const parent = { left: horizontal === "left" ? 8 : 100, right: horizontal === "left" ? 240 : 332, top: 8, bottom: 190 };
    const width = maxSubmenuWidth(parent, horizontal, 340);
    const third = placeViewportAwareSubmenu(parent, { width, height: 200 }, { width: 340, height: 270 }, 4, 8, horizontal);
    expect(width).toBe(188);
    if (horizontal === "left") expect(third.left + width).toBe(parent.right - 44);
    else expect(third.left).toBe(parent.left + 44);
  });
});
