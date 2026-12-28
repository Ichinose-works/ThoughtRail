// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { useWarningDismissals, type AppWarning } from "./useWarningDismissals";
import { WarningNotices } from "../components/WarningNotices";

afterEach(() => { localStorage.clear(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const warning: AppWarning = { id: "backup:library-a", title: "数据库备份提醒", message: "附件目录不可读，请检查目录权限。", section: "backup" };
function Probe({ value = warning }: { value?: AppWarning }) {
  const state = useWarningDismissals();
  return <><output>{state.isDismissed(value) ? "已忽略" : "有提示"}</output>
    <WarningNotices warnings={[value]} isDismissed={state.isDismissed} onDismiss={state.dismiss} onRestore={state.restore} /></>;
}

it("shows the full cause, synchronizes dismissal, remembers it on reopen and allows restoring it", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div"), root = createRoot(host);
  try {
    await act(async () => root.render(<><Probe key="a" /><Probe key="b" /></>));
    expect(host.textContent).toContain(warning.message);
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label$="不再提醒此项"]')!.click());
    expect([...host.querySelectorAll("output")].map(node => node.textContent)).toEqual(["已忽略", "已忽略"]);
    expect(host.querySelectorAll(".warning-notices__ignored")).toHaveLength(2);
    await act(async () => root.render(<Probe key="reopened" />));
    expect(host.querySelector("output")?.textContent).toBe("已忽略");
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label$="恢复提醒"]')!.click());
    expect(host.querySelector("output")?.textContent).toBe("有提示");
  } finally { await act(async () => root.unmount()); }
});

it("does not suppress a changed reason or another library's warning", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div"), root = createRoot(host);
  try {
    await act(async () => root.render(<Probe />));
    await act(async () => host.querySelector<HTMLButtonElement>("button")!.click());
    await act(async () => root.render(<Probe value={{ ...warning, message: "磁盘空间不足。" }} />));
    expect(host.querySelector("output")?.textContent).toBe("有提示");
    await act(async () => root.render(<Probe value={{ ...warning, id: "backup:library-b" }} />));
    expect(host.querySelector("output")?.textContent).toBe("有提示");
    expect(warning.message).toBe("附件目录不可读，请检查目录权限。");
  } finally { await act(async () => root.unmount()); }
});
