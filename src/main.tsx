/// <reference types="vite/client" />
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./workspace.css";
import { language, saveLanguage } from "./i18n/language";
import { setNativeLanguage } from "./services/nativeLanguage";
import { startErrorCapture, startResponsivenessProbe } from "./services/diagnostics";

const stopResponsivenessProbe = startResponsivenessProbe();
const stopErrorCapture = startErrorCapture();
if (import.meta.hot) import.meta.hot.dispose(() => { stopResponsivenessProbe(); stopErrorCapture(); });

saveLanguage(language);
document.documentElement.lang = language;
// The first call of the window, so names made up while the library opens already follow it.
void setNativeLanguage(language);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
