import { build } from "esbuild";
import { createRequire } from "node:module";
const require = createRequire(new URL("../../../app/package.json", import.meta.url));
const { themeVariables } = require("@mothership/ui/theme");

/** Serves real extension components with isolated data for visual comparison; no platform credentials are used. */
const server = Bun.serve({ hostname: "127.0.0.1", port: Number(process.env.PORT ?? 4195), async fetch(request) {
  const url = new URL(request.url);
  if (url.pathname === "/app.js" || url.pathname === "/export.js") {
    const result = await build({ entryPoints: [import.meta.dir + (url.pathname === "/export.js" ? "/app-export-ui-client.mjs" : "/plugin-market-ui-client.mjs")], nodePaths: [import.meta.dir + "/../../../app/node_modules"], bundle: true, format: "esm", write: false });
    return new Response(result.outputFiles[0]!.contents, { headers: { "Content-Type": "text/javascript" } });
  }
  if (url.pathname !== "/") return new Response(null, { status: 404 });
  const theme = url.searchParams.get("theme") === "dark" ? "dark" : "light";
  return new Response(`<!doctype html><html lang="zh-CN" data-ms-theme="${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>企业插件 · 隔离视觉验收</title><style>${themeVariables}
  *{box-sizing:border-box}body{margin:0;background:var(--ms-paper);color:var(--ms-ink);font:14px/1.65 var(--ms-font)}#app>div{display:flex;flex-direction:column}main{max-width:1400px;margin:auto;padding:34px 38px}.preview-note{font-size:12px;color:var(--ms-muted);margin:0 0 20px}.preview-tabs{display:flex;gap:24px;margin-bottom:27px;border-bottom:1px solid var(--ms-divider)}.preview-tabs button{font:inherit;background:transparent;color:var(--ms-muted);padding:12px 0;border:0;cursor:pointer}.preview-tabs button[aria-pressed=true]{color:var(--ms-brand);border-bottom:2px solid var(--ms-brand)}@media(max-width:540px){main{padding:24px 16px}}
  </style></head><body><main><p class="preview-note">真实扩展组件 · 隔离测试数据 · 投稿和安装不会发送到平台</p><div id="app"></div></main><script type="module" src="${url.searchParams.has("export") ? "/export.js" : "/app.js"}"></script></body></html>`, { headers: { "Content-Type": "text/html" } });
} });
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => { server.stop(true); process.exit(0); });
console.log("UI preview: " + server.url);
