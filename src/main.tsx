/// <reference types="vite/client" />
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./workspace.css";
import { startErrorCapture, startResponsivenessProbe } from "./services/diagnostics";

const stopResponsivenessProbe = startResponsivenessProbe();
const stopErrorCapture = startErrorCapture();
if (import.meta.hot) import.meta.hot.dispose(() => { stopResponsivenessProbe(); stopErrorCapture(); });

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
