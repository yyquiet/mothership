import { expect, test } from "bun:test";
import { buildSync } from "esbuild";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(new URL("../../../app/package.json", import.meta.url));
const react = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const serverReact = { ...react, useSyncExternalStore: (subscribe, getSnapshot) => react.useSyncExternalStore(subscribe, getSnapshot, getSnapshot) };
const source = fileURLToPath(new URL("../image/appearance/client.mjs", import.meta.url));
// Expose the private view only inside this test bundle, preserving the native Client's production exports.
const bundle = buildSync({ stdin: { contents: readFileSync(source, "utf8") + "\nexport { RecoveryAction };", resolveDir: dirname(source) },
  bundle: true, platform: "node", format: "cjs", external: ["react"], write: false });
const view = { exports: {} };
new Function("require", "module", "exports", bundle.outputFiles[0].text)(id => id === "react" ? serverReact : require(id), view, view.exports);

function render(status, wide = true, targetKnown = true) {
  const snapshot = { status, attempt: 2 };
  return renderToStaticMarkup(react.createElement(view.exports.RecoveryAction, {
    recovery: { subscribe: () => () => {}, getSnapshot: () => snapshot }, wide, reconnect() {}, hasTarget: () => targetKnown,
  }));
}

test.each([undefined, "connected", "connecting", "paused"])("the %s state has no manual reconnect action", status => {
  expect(render(status)).not.toContain("<button");
  expect(render(status, false)).not.toContain("<button");
});

test.each(["denied", "exhausted", "error"])("a terminal %s failure exposes accessible recovery in either sidebar width", status => {
  for (const wide of [true, false]) {
    expect(render(status, wide)).toContain('aria-label="重新连接工作台"');
    expect(render(status, wide, false)).toContain('aria-label="返回 Mothership 控制台"');
  }
});
