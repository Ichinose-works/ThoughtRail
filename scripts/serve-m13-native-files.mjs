import { createServer } from "vite";
const server = await createServer({ plugins: [{ name: "native-resource-fixture", transformIndexHtml(html) {
  return html.replace('/src/main.tsx', '/scripts/fixtures/m13-native-files.tsx');
} }], server: { host: "127.0.0.1", port: 1420, strictPort: true } });
await server.listen(); server.printUrls();
