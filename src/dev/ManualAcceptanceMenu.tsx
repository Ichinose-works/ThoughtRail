import { useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useDismissibleToolbarMenu } from "../components/ToolbarMenus";
import type { SampleLibraryTitle } from "../hooks/useLibraryTitleRun";
import { restoreManualAcceptance, type ManualAcceptance } from "./manualAcceptance";
import "./manualAcceptance.css";

interface Props {
  sample: ManualAcceptance;
  openDocument: (id: string) => Promise<boolean>;
  flush: () => Promise<boolean>;
  simulateTitle: (draftId: string, result: () => Promise<string>) => Promise<void>;
  simulateLibraryTitles: (result: SampleLibraryTitle) => Promise<void>;
  reportError: (message: string) => void;
}

/** A simulated library-wide title: 1.5 seconds per document, interrupted at once by a pause. */
const simulatedLibraryTitle: SampleLibraryTitle = async (doc, signal) => {
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, 1500);
    signal.addEventListener("abort", () => { clearTimeout(timer); reject(new DOMException("已暂停", "AbortError")); }, { once: true });
  });
  const line = doc.body.split(/\r?\n/).map(text => text.replace(/^[#>*\-\s]+/, "").trim()).find(Boolean) ?? "";
  return `模拟拟题·${[...line].slice(0, 12).join("")}`;
};

export function ManualAcceptanceMenu({sample, openDocument, flush, simulateTitle, simulateLibraryTitles, reportError}: Props) {
  const menu = useDismissibleToolbarMenu();
  const panelId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const [resetting, setResetting] = useState(false);
  useLayoutEffect(() => {
    const corner = menu.ref.current;
    const shell = corner?.parentElement;
    if (!corner || !shell) return;
    let rows: Element[] = [];
    const place = () => {
      const frame = shell.getBoundingClientRect();
      const size = corner.offsetWidth;
      const obstacles = rows.flatMap(row => [...row.querySelectorAll<HTMLElement>(
        "button, input, summary, [role=tab], h2"
      )]).filter(el => !el.closest('[role="menu"], [role="dialog"]')).map(el => el.getBoundingClientRect())
        .filter(rect => rect.width && rect.height);
      // Try the right edge first, moving past actual controls on a crowded toolbar.
      const margin = 18;
      const right = [margin, ...obstacles.map(rect => frame.right - rect.left + 3)
        .filter(x => x > margin && x < Math.min(136, frame.width / 3)).sort((a,b) => a-b)];
      const tops = [4, ...obstacles.map(rect => rect.bottom - frame.top + 3)
        .filter(y => y > 4 && y < frame.height - size - 4).sort((a,b) => a-b)];
      for (const top of tops) {
        for (const inset of right) {
          const x = frame.right - inset;
          const y = frame.top + top;
          const fits = (width: number) => obstacles.every(rect => x <= rect.left - 2 || x - width >= rect.right + 2 ||
            y + size <= rect.top - 2 || y >= rect.bottom + 2);
          if (!fits(size)) continue;
          corner.style.setProperty("--acceptance-top", top + "px");
          corner.style.setProperty("--acceptance-right", inset + "px");
          corner.toggleAttribute("data-label-below", !fits(size + 60));
          return;
        }
      }
    };
    const sizes = new ResizeObserver(place);
    const controls = new MutationObserver(place);
    const watch = () => {
      sizes.disconnect();
      controls.disconnect();
      const panel = shell.querySelector(":scope > .side-draft-panel");
      rows = panel ? [...panel.querySelectorAll(":scope > header, :scope > .side-draft-tabbar")]
        : [...shell.querySelectorAll(":scope > .workspace > .workspace-toolbar, :scope > .workspace .tabs")];
      sizes.observe(shell);
      sizes.observe(corner);
      for (const row of rows) {
        sizes.observe(row);
        controls.observe(row, {childList:true, subtree:true, attributes:true, attributeFilter:["hidden","class"]});
      }
      place();
    };
    const layout = new MutationObserver(watch);
    layout.observe(shell, {childList:true, attributes:true, attributeFilter:["class","style"]});
    watch();
    return () => { layout.disconnect(); controls.disconnect(); sizes.disconnect(); };
  }, [menu.ref]);
  async function run(action: () => Promise<unknown>) {
    menu.setOpen(false);
    setBusy(true);
    try { await action(); } catch (error) { reportError(String(error)); }
    finally { setBusy(false); }
  }
  async function restore() {
    if (!window.confirm("恢复所有标准样本？此验收库的自建文档和试写将被清除。")) return;
    setResetting(true);
    try {
      if (!await flush()) throw new Error("还有未保存的输入，请先处理后再恢复样本。");
      await restoreManualAcceptance();
      sessionStorage.setItem("thoughtrail.acceptance.openHome", sample.vaultId);
      window.location.reload();
    } catch (error) { setResetting(false); throw error; }
  }
  async function simulate() {
    if (!await openDocument(sample.draftId)) throw new Error("找不到拟题样稿，可先恢复所有样本。");
    await simulateTitle(sample.draftId, async () => {
      await new Promise(resolve => setTimeout(resolve, 2200));
      return "雨后站台的灯光";
    });
  }
  return <div className="manual-acceptance-corner" ref={menu.ref} onBlur={event => {
    if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) menu.setOpen(false);
  }} onKeyDown={event => {
    if (menu.open && event.key === "Escape") {
      event.preventDefault();
      menu.setOpen(false);
      trigger.current?.focus();
    }
  }}>
    <button ref={trigger} type="button" className="manual-acceptance-trigger" aria-label="开发验收" aria-controls={menu.open ? panelId : undefined}
      aria-expanded={menu.open} disabled={busy} onClick={() => menu.setOpen(!menu.open)}>
      <svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M7 4H5a1.5 1.5 0 0 0-1.5 1.5v10A1.5 1.5 0 0 0 5 17h10a1.5 1.5 0 0 0 1.5-1.5v-10A1.5 1.5 0 0 0 15 4h-2"/><rect x="7" y="2" width="6" height="4" rx="1.3"/><path d="m7 11 2 2 4-4"/>
      </svg>
      <span className="manual-acceptance-label" aria-hidden="true">开发验收</span>
    </button>
    {menu.open && <div id={panelId} className="manual-acceptance-menu" role="group" aria-label="开发验收操作">
      <button type="button" onClick={() => void run(restore)}>恢复所有样本</button>
      <details>
        <summary>特殊操作</summary>
        <button type="button" onClick={() => void run(simulate)}>模拟一次拟题</button>
        <button type="button" onClick={() => void run(async () => {
          // The run keeps going in the corner panel; the menu stays usable.
          void simulateLibraryTitles(simulatedLibraryTitle).catch(error => reportError(String(error)));
        })}>模拟全库拟题</button>
        <button type="button" onClick={() => void run(async () => {
          // A real stall of the page, long enough to pass the 1-second problem threshold whatever the timer phase.
          await new Promise(resolve => setTimeout(resolve, 150));
          const end = performance.now() + 2500;
          while (performance.now() < end) { /* hold the page */ }
        })}>模拟界面停顿（约 2.5 秒）</button>
      </details>
      {sample.preferenceNotice && <small role="status">{sample.preferenceNotice}</small>}
    </div>}
    {resetting && createPortal(<div className="dialog-backdrop" role="status">正在恢复验收样本…</div>, document.body)}
  </div>;
}
