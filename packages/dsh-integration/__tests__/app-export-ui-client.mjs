import { createRoot } from "react-dom/client";
import { apply } from "../image/app-export/client.mjs";
import { marketStyles } from "../image/plugins/styles.mjs";

const style = document.createElement("style");
style.textContent = marketStyles;
document.head.append(style);
const query = new URLSearchParams(location.search);
const root = createRoot(document.querySelector("#app"));
const calls = (window.calls = []);
const confirmations = (window.confirmations = []);
window.leave = () => root.unmount();
let prepared;
let lang = "zh",
  catalog,
  render;
const listeners = new Set();
window.switchLocale = () => {
  lang = lang === "zh" ? "en" : "zh";
  for (const callback of listeners) callback();
};
const projects = [
  { name: "@app/contract-assistant", version: "1.0.0", source: "local", enabled: true },
  { name: "@org/" + "workbench-".repeat(12) + "plugin", version: "1.1.0", source: "enterprise", enabled: false },
];
if (query.has("blocked")) {
  Object.assign(projects[0], { unavailable: true, reason: "loadFailed" });
  Object.assign(projects[1], { unavailable: true, reason: "denied" });
}
const data = { enabled: !query.has("disabled"), limits: { maxBundles: 50, maxBytes: 524288000 }, items: [] };
const id = crypto.randomUUID();
if (query.has("previewError"))
  data.items.push({
    id,
    name: "Existing app",
    version: "1.0.0",
    createdAt: new Date().toISOString(),
    status: "ready",
    expiresAt: new Date(Date.now() + 86400000).toISOString(),
    sha256: "e".repeat(64),
    size: 256,
  });
if (query.has("quota"))
  data.items.push({
    id,
    name: "Existing app",
    version: "1.0.0",
    createdAt: new Date().toISOString(),
    status: "failed",
    errorCode: "APP_EXPORT_QUOTA_EXCEEDED",
    errorParams: { maxBytes: 2 * 1024 ** 3 },
    requestId: id,
  });
if (query.has("retry")) {
  projects.push({ name: "@app/broken", version: "1.2.0", source: "local", enabled: true, unavailable: true });
  const status = query.get("retry") || "failed";
  data.items.push({
    id,
    name: "Previous app",
    version: "1.2.3",
    description: "My notes",
    pluginNames: [projects[1].name, "@app/removed", "@app/broken"],
    createdAt: new Date().toISOString(),
    status,
    expiresAt: new Date(Date.now() - 1000).toISOString(),
    errorCode: "APP_EXPORT_INTERRUPTED",
  });
}
if (query.has("history")) {
  data.items = Array.from({ length: 21 }, (_, i) => ({
    id: crypto.randomUUID(),
    name: "History " + (i + 1),
    version: "1.0.0",
    createdAt: new Date().toISOString(),
    status: "cancelled",
  }));
}
window.fetch = async (path, options) => {
  calls.push(options.method);
  if (query.has("denied")) return new Response(null, { status: 403 });
  const headers = { "x-mothership-plugin-binding": "fixture" };
  if (query.has("previewError") && calls.includes("preview") && query.has("refreshError")) {
    query.delete("refreshError");
    return Response.json({ requestId: id, error: { code: "APP_EXPORT_INTERRUPTED", message: "Interrupted" } }, { status: 503, headers });
  }
  const offset = Number(new URL(path, location.href).searchParams.get("offset"));
  let result = { ...data, total: data.items.length, items: data.items.slice(offset, offset + 20) };
  if (path.endsWith("/cancel")) {
    result = Object.assign(data.items[0], { status: "cancelled" });
  } else if (options.method === "POST") {
    const body = JSON.parse(options.body);
    confirmations.push(body);
    const { input, confirmedEnterprise, previewId } = body;
    if (prepared !== previewId || !previewId || Object.keys(body).length !== 3) throw Error("Unprepared confirmation");
    if (confirmedEnterprise !== input.plugins.some((p) => p.source === "enterprise")) throw Error("Invalid consent");
    if (confirmations.length === 1) {
      if (query.has("pending")) await new Promise((resolve) => (window.finish = resolve));
      if (query.has("lost")) throw Error("Connection interrupted");
      if (query.has("reject"))
        return Response.json(
          { requestId: id, error: { code: "APP_EXPORT_QUOTA_EXCEEDED", message: "Quota exceeded" } },
          { status: 409, headers },
        );
      if (query.has("unavailable")) return new Response(null, { status: 503 });
    }
    const job = {
      id,
      createdAt: new Date().toISOString(),
      name: input.name,
      version: input.version,
      description: input.description,
      pluginNames: input.plugins.map((p) => p.name),
      status: "ready",
      expiresAt: new Date(Date.now() + 86400000).toISOString(),
      size: 256,
      sha256: "e".repeat(64),
    };
    data.items = [job];
    if (query.has("committed")) throw Error("Response lost after commit");
    result = { job: query.has("cached") ? job : { ...job, status: "building" } };
  }
  return Response.json({ requestId: crypto.randomUUID(), data: result }, { headers });
};
apply({
  effect: (fn) => fn(),
  locale: {
    getSnapshot: () => ({ active: lang }),
    register: (_, value) => {
      catalog = value;
    },
    bind: () => (key, params) => catalog[lang][key].replace(/\{(\w+)\}/g, (_, name) => params?.[name]),
    subscribe: (callback) => {
      listeners.add(callback);
      return () => listeners.delete(callback);
    },
  },
  slots: {
    inject: (_, callback) => callback(),
    register: (_, callback) => {
      render = callback;
      root.render(render());
      return () => root.unmount();
    },
  },
  connection: {
    generation: { getSnapshot: () => ({ id: 1 }), subscribe: () => () => {} },
    rpc: {
      call: async (_, method, { args: { input } }) => {
        if (method !== "mothershipAppExport/invoke" || input.binding !== "fixture") throw Error("Invalid binding");
        calls.push(input.method);
        let ok = null;
        if (input.method === "projects") ok = projects;
        if (input.method === "prepare") {
          if (query.has("stale") || (query.has("committed") && data.items.length))
            return { ok: true, value: { error: "APP_EXPORT_SOURCE_CHANGED" } };
          prepared = input.previewId;
        }
        if (["unprepare", "release"].includes(input.method)) prepared = undefined;
        if (input.method === "preview") {
          if (query.has("previewError")) {
            const diagnostic = { rule: "unbundled-dependency", file: "package.json", reference: "@agentclientprotocol/sdk" };
            return { ok: true, value: { error: "OPEN_DEPENDENCY", packageName: input.selected[0], issue: { diagnostic } } };
          }
          const selected = projects.filter((p) => input.selected.includes(p.name));
          ok = {
            previewId: crypto.randomUUID(),
            brand: { name: "Example" },
            estimatedSize: 256,
            input: {
              ...input,
              nodeVersion: "24.24.0",
              dshVersion: "0.2.2-rc.5",
              pnpmVersion: "11.28.5",
              plugins: selected.map((p) => ({ ...p, size: 128, sha256: "f".repeat(64) })),
            },
            notes: selected.map((p) => ({
              enabled: p.enabled,
              dependencies: p.enabled ? [] : [{ kind: "mcp", versionId: id }],
            })),
          };
        }
        return { ok: true, value: { ok } };
      },
    },
  },
});
