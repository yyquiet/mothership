import reservedPackages from "./plugin-reserved-packages.json";

/** Offline publication capabilities verified against the pinned DSH web image and native ModuleLoader. */
export const pluginCompatibility = Object.freeze({
  dshVersion: "0.2.2-rc.5",
  hostPeers: Object.freeze({
    "@deepseek-ai/cordis": "4.1.0",
    "@deepseek-ai/dsh-typert-protocol": "0.2.2-rc.5",
    "@deepseek-ai/schemastery": "3.19.0",
    "@deepseek-ai/dsh-client-ui-renderer": "0.2.2-rc.5",
  }),
  clientModules: Object.freeze(["react", "@deepseek-ai/dsh-client-ui-renderer"]),
  reservedPackages: Object.freeze([...reservedPackages, "@mothership/dsh-resources", "@mothership/dsh-appearance"]),
  reservedRows: Object.freeze([
    "mothership-appearance",
    "mothership-managed-resources",
    "mothership-resource-viewer",
    "plugin-manager",
    "tool-plugin-manager",
    "ui-plugin-manager",
    "plugin-inventory",
    "ui-settings-plugin-inventory",
  ]),
});
