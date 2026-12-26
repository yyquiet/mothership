import { buildSync } from "esbuild";
import { createRequire } from "node:module";

const require = createRequire(new URL("../../../app/package.json", import.meta.url));
const react = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const serverReact = { ...react, useSyncExternalStore: (subscribe, getSnapshot) => react.useSyncExternalStore(subscribe, getSnapshot, getSnapshot) };
const bundle = buildSync({ stdin: { resolveDir: import.meta.dir, contents: `
  export { ResourcePanel } from "../image/resources/view.mjs";
  export { installLocale } from "../image/locale.mjs";
` },
  bundle: true, platform: "node", format: "cjs", external: ["react"], write: false });
const view = { exports: {} };
new Function("require", "module", "exports", bundle.outputFiles[0].text)(id => id === "react" ? serverReact : require(id), view, view.exports);

export function renderPanel(catalog, snapshot, navigation = {}) {
  const data = { catalog, status: "ready", usage: null, usageStatus: "ready", stack: [], ...snapshot };
  return renderToStaticMarkup(react.createElement(view.exports.ResourcePanel, {
    viewer: { getSnapshot: () => data }, navigation: { category: "model", breakdown: false, query: "", ...navigation },
  }));
}

export function withResourceLocale(language, run) {
  let uninstall, packs;
  const locale = {
    register(_namespace, dictionaries) {
      packs = dictionaries;
      return () => { packs = undefined; };
    },
    bind: () => (key, params) => packs[language][key].replace(/\{(\w+)\}/g, (raw, name) => params?.[name] ?? raw),
    getSnapshot: () => ({ active: language }),
  };
  view.exports.installLocale({ locale, effect: setup => { uninstall = setup(); } }, "mothership.resources");
  try { return run(); } finally { uninstall(); }
}
