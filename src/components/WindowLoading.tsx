import { useState, type CSSProperties } from "react";
import { loadThemePreferences, themeCssVariables } from "../utils/themePreferences";

/** Shared by process launch, library binding and the first document/lease load. */
export function WindowLoading({ error, embedded = false }: { error?: string; embedded?: boolean } = {}) {
  const [theme] = useState(loadThemePreferences);
  return <main className={`window-loading${embedded ? " window-loading--embedded" : ""}`} style={themeCssVariables(theme) as CSSProperties}>
    <div role={error ? "alert" : "status"} aria-live="polite"><strong>{error ? "ThoughtRail 启动未完成" : "ThoughtRail"}</strong><span>{error ?? "正在打开…"}</span>{error && <span>请检查启动参数或错误原因后重新打开。</span>}</div>
  </main>;
}
