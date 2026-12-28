// Explicit native M12 measurement config; the normal dev/build config is unchanged.
import { appendFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig, mergeConfig, type Plugin } from "vite";
import base from "../vite.config";

const output = resolve("src-tauri/target/m12-native-profile.jsonl");
const runtime = "/scripts/fixtures/m12-profile-runtime.ts";
const profile: Plugin = {
  name: "m12-bounded-native-measurement",
  apply: "serve",
  enforce: "pre",
  configureServer(server) {
    mkdirSync(resolve("src-tauri/target"), { recursive: true });
    server.middlewares.use("/__m12_profile", (request, response) => {
      if (request.method !== "POST") { response.statusCode = 405; response.end(); return; }
      let body = "";
      request.on("data", chunk => { body += chunk; if (body.length > 200_000) request.destroy(); });
      request.on("end", () => {
        try {
          const rows = JSON.parse(body);
          if (!Array.isArray(rows) || rows.length > 2000) throw new Error("Invalid batch");
          appendFileSync(output, rows.map(row => JSON.stringify(row)).join("\n") + "\n");
          response.statusCode = 204;
        } catch { response.statusCode = 400; }
        response.end();
      });
    });
  },
  transform(source, id) {
    const path = id.replaceAll("\\", "/");
    if (path.endsWith("/src/main.tsx")) {
      return source.replace('import { StrictMode }', 'import { Profiler, StrictMode }')
        .replace('import App from', `import { profileRender } from "${runtime}";\nimport App from`)
        .replace("<App />", '<Profiler id="app" onRender={profileRender}><App /></Profiler>');
    }
    if (/\/src\/services\/(vault|windowing)\.ts$/.test(path)) {
      return source.replace('import { invoke } from "@tauri-apps/api/core";',
        `import { invoke as originalInvoke } from "@tauri-apps/api/core";\nimport { measuredInvoke } from "${runtime}";\nconst invoke: typeof originalInvoke = measuredInvoke;`);
    }
    if (path.endsWith("/src/hooks/useVaultDocuments.ts")) {
      return `import { profileEvent } from "${runtime}";\n` + source.replace(
        'void listenForVaultChanges((payload) => {',
        'void listenForVaultChanges((payload) => { profileEvent("notification", 0, payload.kind);'
      );
    }
    if (path.endsWith("/src/components/MarkdownEditor.tsx")) {
      return `import { profileEditorUpdate } from "${runtime}";\n` + source.replace(
        'EditorView.updateListener.of((update) => {',
        'EditorView.updateListener.of((update) => { if (update.docChanged) profileEditorUpdate();'
      );
    }
  }
};

export default defineConfig(mergeConfig(base, { plugins: [profile] }));
