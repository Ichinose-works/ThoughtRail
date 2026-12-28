// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { LocalFontPicker } from "./LocalFontPicker";
import { loadLocalFontFamilies } from "../services/localFonts";
vi.mock("../services/localFonts", () => ({ loadLocalFontFamilies: vi.fn() }));

it.each([false, true])("keeps manual values and searches/selects family names (enumeration fails=%s)", async failed => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(loadLocalFontFamilies)[failed ? 'mockRejectedValueOnce' : 'mockResolvedValueOnce'](failed ? new Error('test') as never : ['Arial', 'Consolas', '宋体'] as never);
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host);
  function Fixture() { const [value, setValue] = useState('Missing Saved Font'); return <LocalFontPicker value={value} onChange={setValue} />; }
  try {
    await act(async () => root.render(<Fixture />));
    expect(host.querySelector<HTMLInputElement>('input:not([type="search"])')!.value).toBe('Missing Saved Font');
    if (failed) expect(host.textContent).toContain('可继续手动填写');
    else {
      const search = host.querySelector<HTMLInputElement>('input[type="search"]')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'con');
        search.dispatchEvent(new Event('input', { bubbles: true }));
      });
      expect([...host.querySelectorAll('option')].map(el => el.textContent)).toEqual(['选择字体', 'Consolas']);
      await act(async () => {
        const list = host.querySelector('select')!; list.value = 'Consolas';
        list.dispatchEvent(new Event('change', { bubbles: true }));
      });
      expect(host.querySelector<HTMLInputElement>('input:not([type="search"])')!.value).toBe('Consolas');
    }
  } finally { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); }
});
