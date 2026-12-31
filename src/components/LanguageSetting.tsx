import { useState } from "react";
import { language, LANGUAGES, readLanguage, saveLanguage, type Language } from "../i18n/language";
import { untranslated } from "../i18n/runtime";
import { setNativeLanguage } from "../services/nativeLanguage";

/** Written in the language that was chosen, for someone who may not read the current one. */
const REOPEN: Record<Language, string> = { "zh-Hans": untranslated("重新打开窗口后，界面改用中文。"), en: "Reopen the window to use English." };

export function LanguageSetting() {
  const [chosen, setChosen] = useState<Language>(() => { try { return readLanguage(window.localStorage, language); } catch { return language; } });
  return <section className="editor-display-setting">
    <div><strong>语言（Language）</strong>{chosen !== language && <span role="status">{REOPEN[chosen]}</span>}</div>
    <select aria-label="语言（Language）" value={chosen} onChange={event => {
      const next = event.target.value as Language;
      setChosen(next); saveLanguage(next); void setNativeLanguage(next);
    }}>{LANGUAGES.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}</select>
  </section>;
}
