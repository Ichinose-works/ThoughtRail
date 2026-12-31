import { configDefaults, defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import tauriConfig from "./src-tauri/tauri.conf.json";
import { translateInterface } from "./scripts/i18n/transform.mjs";

// Tauri cannot inject CSP into Vite's HTTP responses. Keep both servers on
// the policy declared in tauri.conf.json; preview uses the production policy.
const cspHeader = (policy: Record<string, string>) => Object.entries(policy)
  .map(([directive, sources]) => `${directive} ${sources}`).join("; ");

export default defineConfig({
  plugins: [translateInterface(), react()],
  clearScreen: false,
  test: {
    env: { VITE_LANGUAGE: "zh-Hans" },
    setupFiles: ["./src/vitest.setup.ts"],
    exclude: [...configDefaults.exclude, "**/.local/**", "**/src-tauri/target/**"]
  },
  server: {
    host: "127.0.0.1",
    port: 1420,
    strictPort: true,
    headers: { "Content-Security-Policy": cspHeader(tauriConfig.app.security.devCsp) },
    watch: {
      ignored: ["**/.local/**", "**/src-tauri/target/**"]
    }
  },
  preview: {
    host: "127.0.0.1",
    headers: { "Content-Security-Policy": cspHeader(tauriConfig.app.security.csp) }
  }
});
