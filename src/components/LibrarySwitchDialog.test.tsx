import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { KnownLibraryView } from "../services/libraries";
import type { WindowLibraryContext } from "../services/windowing";
import { LibrarySwitchDialog } from "./LibrarySwitchDialog";

const currentContext: WindowLibraryContext = {
  windowId: "018f0000-0000-7000-8000-000000000401",
  libraryId: "018f0000-0000-7000-8000-000000000402",
  libraryName: "当前库",
  libraryPath: "C:\\ThoughtRail\\current.idea-vault",
  bindingGeneration: 11
};

const libraries: KnownLibraryView[] = [
  {
    libraryId: currentContext.libraryId,
    name: currentContext.libraryName,
    path: currentContext.libraryPath,
    lastOpenedAt: 1_788_000_000_000,
    status: "available",
    error: null
  },
  {
    libraryId: "018f0000-0000-7000-8000-000000000403",
    name: "故事库",
    path: "C:\\ThoughtRail\\stories.idea-vault",
    lastOpenedAt: 1_787_000_000_000,
    status: "available",
    error: null
  },
  {
    libraryId: "018f0000-0000-7000-8000-000000000404",
    name: "离线库",
    path: "D:\\missing.idea-vault",
    lastOpenedAt: null,
    status: "missing",
    error: "路径不存在"
  }
];

describe("LibrarySwitchDialog", () => {
  it("distinguishes the current, available and unavailable libraries", () => {
    const markup = renderToStaticMarkup(
      <LibrarySwitchDialog
        currentContext={currentContext}
        libraries={libraries}
        loading={false}
        busy={false}
        operation={null}
        error={null}
        shortcut="Ctrl+Shift+P"
        creationTarget={null}
        creationName=""
        creationNameError={null}
        choosingCreationDirectory={false}
        onRefresh={vi.fn()}
        onChooseDirectory={vi.fn()}
        onChooseCreationDirectory={vi.fn()}
        onCreationNameChange={vi.fn()}
        onConfirmCreation={vi.fn()}
        onCancelCreation={vi.fn()}
        onSwitchExistingCreationTarget={vi.fn()}
        onSwitch={vi.fn()}
        onRelocate={vi.fn()}
        onClose={vi.fn()}
      />
    );

    expect(markup).toContain("切换想法库");
    expect(markup).toContain("切换只影响当前窗口");
    expect(markup).toContain("Ctrl+Shift+P");
    expect(markup).toContain("故事库");
    expect(markup).toContain("新建文档库…");
    expect(markup).toContain("路径失效");
    expect(markup).toContain("重新定位「离线库」…");
    expect(markup).toContain("当前</span>");
    expect(markup.match(/disabled=""/g)?.length).toBeGreaterThanOrEqual(2);
  });

  it("keeps the dialog locked while a safe transition is running", () => {
    const markup = renderToStaticMarkup(
      <LibrarySwitchDialog
        currentContext={currentContext}
        libraries={libraries}
        loading={false}
        busy
        operation="create"
        error={null}
        shortcut="Ctrl+Shift+P"
        creationTarget={null}
        creationName=""
        creationNameError={null}
        choosingCreationDirectory={false}
        onRefresh={vi.fn()}
        onChooseDirectory={vi.fn()}
        onChooseCreationDirectory={vi.fn()}
        onCreationNameChange={vi.fn()}
        onConfirmCreation={vi.fn()}
        onCancelCreation={vi.fn()}
        onSwitchExistingCreationTarget={vi.fn()}
        onSwitch={vi.fn()}
        onClose={vi.fn()}
      />
    );

    expect(markup).toContain('aria-busy="true"');
    expect(markup).toContain("正在保存当前库并创建新库");
  });

  it("hides Windows extended-length prefixes without changing the switch target", () => {
    const prefixedContext = {
      ...currentContext,
      libraryPath: "\\\\?\\C:\\ThoughtRail\\current.idea-vault"
    };
    const markup = renderToStaticMarkup(
      <LibrarySwitchDialog
        currentContext={prefixedContext}
        libraries={[]}
        loading={false}
        busy={false}
        operation={null}
        error={null}
        shortcut="Ctrl+Shift+P"
        creationTarget={null}
        creationName=""
        creationNameError={null}
        choosingCreationDirectory={false}
        onRefresh={vi.fn()}
        onChooseDirectory={vi.fn()}
        onChooseCreationDirectory={vi.fn()}
        onCreationNameChange={vi.fn()}
        onConfirmCreation={vi.fn()}
        onCancelCreation={vi.fn()}
        onSwitchExistingCreationTarget={vi.fn()}
        onSwitch={vi.fn()}
        onClose={vi.fn()}
      />
    );

    expect(markup).toContain("C:\\ThoughtRail\\current.idea-vault");
    expect(markup).not.toContain("\\\\?\\");
  });

  it("shows the selected empty directory, editable name and explicit confirmation", () => {
    const markup = renderToStaticMarkup(
      <LibrarySwitchDialog
        currentContext={currentContext}
        libraries={libraries}
        loading={false}
        busy={false}
        operation={null}
        error={null}
        shortcut="Ctrl+Shift+P"
        creationTarget={{
          path: "C:\\ThoughtRail\\第二资料库.idea-vault",
          suggestedName: "第二资料库",
          status: "empty",
          existingLibrary: null,
          error: null
        }}
        creationName="第二资料库"
        creationNameError={null}
        choosingCreationDirectory={false}
        onRefresh={vi.fn()}
        onChooseDirectory={vi.fn()}
        onChooseCreationDirectory={vi.fn()}
        onCreationNameChange={vi.fn()}
        onConfirmCreation={vi.fn()}
        onCancelCreation={vi.fn()}
        onSwitchExistingCreationTarget={vi.fn()}
        onSwitch={vi.fn()}
        onClose={vi.fn()}
      />
    );

    expect(markup).toContain('aria-label="确认新建文档库"');
    expect(markup).toContain("第二资料库.idea-vault");
    expect(markup).toContain('value="第二资料库"');
    expect(markup).toContain("创建并切换");
    expect(markup).toContain("仅在确认后写入所选空文件夹");
  });

  it("turns an existing vault selection into an explicit switch action", () => {
    const existing = libraries[1];
    const markup = renderToStaticMarkup(
      <LibrarySwitchDialog
        currentContext={currentContext}
        libraries={libraries}
        loading={false}
        busy={false}
        operation={null}
        error={null}
        shortcut="Ctrl+Shift+P"
        creationTarget={{
          path: existing.path,
          suggestedName: existing.name ?? "新想法库",
          status: "existingLibrary",
          existingLibrary: existing,
          error: "所选文件夹已经是 ThoughtRail 想法库"
        }}
        creationName=""
        creationNameError={null}
        choosingCreationDirectory={false}
        onRefresh={vi.fn()}
        onChooseDirectory={vi.fn()}
        onChooseCreationDirectory={vi.fn()}
        onCreationNameChange={vi.fn()}
        onConfirmCreation={vi.fn()}
        onCancelCreation={vi.fn()}
        onSwitchExistingCreationTarget={vi.fn()}
        onSwitch={vi.fn()}
        onClose={vi.fn()}
      />
    );

    expect(markup).toContain("这是已有想法库");
    expect(markup).toContain("不会覆盖或重新创建");
    expect(markup).toContain("切换到此库");
  });
});
