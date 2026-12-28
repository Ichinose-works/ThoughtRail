import { build } from "esbuild";

export async function readWorkspaceStyles() {
  const bundle = await build({entryPoints: ["src/workspace.css"], bundle: true, write: false});
  return bundle.outputFiles[0].text;
}

/** Serve the same component styles as the desktop frontend without writing a bundle to disk. */
export async function buildBrowserFixture(name, mode = "production", format = "esm") {
  const [{ outputFiles }, baseCss] = await Promise.all([
    build({ entryPoints: [`scripts/fixtures/${name}.tsx`], outdir: "out", bundle: true, write: false,
      format, jsx: "automatic", loader: { ".md": "text" },
      define: { "process.env.NODE_ENV": JSON.stringify(mode) } }),
    readWorkspaceStyles()
  ]);
  return {
    js: outputFiles.find(file => file.path.endsWith(".js")).text,
    css: [baseCss, ...outputFiles.filter(file => file.path.endsWith(".css")).map(file => file.text)].join("\n")
  };
}
