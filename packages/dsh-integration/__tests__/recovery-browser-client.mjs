import { createElement } from "react";
import { createRoot } from "react-dom/client";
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
  definition: { bundledDependencies: [], sha256: "a".repeat(64) },
  userEnabled: true,
  observed: "running",
};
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
