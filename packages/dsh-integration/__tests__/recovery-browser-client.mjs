import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { themeVariables } from "@mothership/ui/theme";
import { marketStyles } from "../image/plugins/styles.mjs";
import { Catalog } from "../image/plugins/views/catalog.mjs";
import { InstallConfirm } from "../image/plugins/views/confirm.mjs";
import { createInstallActions } from "../image/plugins/install-actions.mjs";

// Render the actual native contribution with only the DSH transport and removed catalog supplied by the fixture.
const connection = {
  generation: { getSnapshot: () => true, subscribe: () => () => {} },
  rpc: {
    async call(_path, _remote, { args }, signal) {
      return (await fetch("/rpc", { method: "POST", body: JSON.stringify(args.input), signal })).json();
    },
  },
};
const api = { currentBinding: () => "fixture", catalog: async () => [], installed: async () => [] };
const actions = createInstallActions(connection, api);
const testView = new URLSearchParams(location.search).get("view");
const row = {
  name: "验收插件",
  packageName: "receipt-example",
  packageVersion: "1.0.0",
  workspaceId: crypto.randomUUID(),
  resourceId: crypto.randomUUID(),
  versionId: crypto.randomUUID(),
  definition: { description: "目录验收", bundledDependencies: [], sha256: "a".repeat(64) },
  userEnabled: true,
  observed: "running",
};
if (testView === "upgrade") {
  const style = document.createElement("style");
  style.textContent = themeVariables + marketStyles;
  document.head.append(style);
  const { resourceId, versionId, sha256, previous } = JSON.parse(decodeURIComponent(location.hash.slice(1)));
  const current = { ...row, current: true, reason: "allowed", resourceId, versionId, packageVersion: "1.2.2",
    definition: { ...row.definition, sha256, dshRange: "0.2.2-rc.5" } };
  api.catalog = async () => [current];
  api.version = async () => current;
  api.history = async () => [current, { ...row, resourceId, versionId: previous, packageVersion: "1.2.0" }];
}
if (testView === "interrupted") {
  api.catalog = async () => [{ ...row, resourceId: location.hash.slice(1) }];
}
if (testView?.startsWith("history-")) {
  const current = { ...row, current: true, reason: "allowed" };
  const delayed = testView === "history-slow";
  const fresh = testView !== "history-stale";
  const history = {
    resourceId: row.resourceId,
    versionId: crypto.randomUUID(),
    observed: fresh ? "running" : "unknown",
    policy: fresh ? "allowed" : "unknown",
    fresh,
    source: "workspace-report",
    observedAt: "2026-12-05T08:00:00Z",
  };
  let connected = true,
    replaced = false,
    completePrevious;
  if (testView === "history-switch") {
    connection.generation.getSnapshot = () => connected;
    connection.generation.subscribe = (notify) => {
      const change = (event) => {
        connected = event.detail;
        replaced = true;
        notify();
        completePrevious?.();
      };
      window.addEventListener("fixture-connection", change);
      return () => window.removeEventListener("fixture-connection", change);
    };
  }
  api.catalog = async () => (replaced ? [] : [current]);
  actions.inventory = async () => [];
  api.version = async () => current;
  api.history = async () => [current];
  actions.observations = async (signal) => {
    if (testView === "history-denied") throw { status: 403 };
    if (testView === "history-switch" && !replaced)
      return new Promise((resolve) => {
        completePrevious = () => resolve([{ ...row, source: "host", resumable: true }]);
      });
    if (!delayed) return fresh ? [] : [history];
    return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
  };
  // Exercise the production request deadline without holding a Chromium worker for thirty seconds.
  const timeout = window.setTimeout.bind(window);
  window.setTimeout = (callback, ms, ...args) => timeout(callback, ms === 30000 && delayed ? 100 : ms, ...args);
}
const view =
  testView === "install"
    ? createElement(InstallConfirm, {
        row,
        api: { version: async () => ({ ...row, current: true }) },
        actions,
        state: { getSnapshot: () => ({ denied: false }) },
        snapshot: {},
        close() {},
        done() {},
      })
    : testView === "toggle"
      ? createElement(actions.Controls, { installation: row, refresh() {} })
      : createElement(Catalog, { api, connection, actions });
createRoot(document.querySelector("main")).render(view);
