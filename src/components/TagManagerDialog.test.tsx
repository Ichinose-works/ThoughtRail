import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TagManagerDialog } from "./TagManagerDialog";

describe("TagManagerDialog", () => {
  it("shows canonical tags, aliases and reversible merge history", () => {
    const markup = renderToStaticMarkup(
      <TagManagerDialog
        tags={[
          { id: "source", name: "火车", aliases: [], documentCount: 2 },
          { id: "target", name: "列车", aliases: ["鉄道"], documentCount: 4 }
        ]}
        revisions={[{
          id: "revision",
          createdAt: 1_700_000_000_000,
          sourceName: "铁路",
          targetName: "列车",
          affectedDocumentCount: 3,
          status: "active",
          undoneAt: null
        }]}
        loading={false}
        busy={false}
        error={null}
        onRename={() => undefined}
        onAddAlias={() => undefined}
        onRemoveAlias={() => undefined}
        onMerge={() => undefined}
        onUndo={() => undefined}
        onClose={() => undefined}
      />
    );
    expect(markup).toContain("标签融合");
    expect(markup).toContain("维护规范标签");
    expect(markup).toContain("融合重复标签");
    expect(markup).toContain("#火车");
    expect(markup).toContain("#铁路 → #列车");
    expect(markup).toContain("撤回融合");
  });
});
