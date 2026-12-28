import { useEffect, useMemo, useState } from "react";
import { loadLocalFontFamilies } from "../services/localFonts";

export function LocalFontPicker({ value, onChange, scope = "" }: { value: string; onChange: (value: string) => void; scope?: string }) {
  const [families, setFamilies] = useState<string[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState("");
  useEffect(() => {
    let disposed = false;
    void loadLocalFontFamilies().then(names => { if (!disposed) setFamilies(names); },
      () => { if (!disposed) setFailed(true); });
    return () => { disposed = true; };
  }, []);
  const matches = useMemo(() => families?.filter(name => name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())) ?? [], [families, query]);
  return <div className="editor-custom-font">
    {families && <>
      <label><span>{scope ? `筛选${scope}字体` : "搜索本机字体"}</span><input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="输入字体名称筛选" /></label>
      <select aria-label={`${scope}本机字体族`} size={6} value={matches.includes(value) ? value : ""} onChange={event => onChange(event.target.value)}>
        <option value="" disabled>{matches.length ? "选择字体" : "没有匹配字体"}</option>
        {matches.map(name => <option key={name} value={name}>{name}</option>)}
      </select>
      <small>{matches.length} / {families.length} 个字体族；只预览当前选择。</small>
    </>}
    {!families && <small role="status">{failed ? "暂时无法读取本机字体列表，可继续手动填写。" : "正在读取本机字体…"}</small>}
    <label><span>{scope}本机字体名称</span>
      <input value={value} maxLength={128} placeholder="例如 Microsoft YaHei" onChange={event => onChange(event.target.value)} />
    </label>
    <small>也可手动填写；字体不存在或缺少字符时使用系统回退，保留已填写的名称。</small>
  </div>;
}
