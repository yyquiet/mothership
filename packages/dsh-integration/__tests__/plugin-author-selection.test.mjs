import { expect, test } from "bun:test";
import { buildSync } from "esbuild";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(new URL("../../../app/package.json", import.meta.url));
const { createElement: h } = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const output = buildSync({ entryPoints: [fileURLToPath(new URL("../image/plugins/views/author-steps.mjs", import.meta.url))], bundle: true, format: "cjs", platform: "node", external: ["react"], write: false });
const module = { exports: {} };
new Function("require", "module", "exports", output.outputFiles[0].text)(require, module, module.exports);

/** Renders the real preparation UI; the source read boundary is supplied as frozen test data. */
function markup(selectionMode, count, selected = false, busy = false) {
  const items = Array.from({ length: count }, (_, index) => ({ id: "entry-" + index, name: "组件 " + index, moduleName: "@team/entry-" + index, packageVersion: "1.0.0", defaultEnabled: true }));
  return renderToStaticMarkup(h(module.exports.AuthorPreparation, {
    mode: "compose", name: "组合包", packageName: "@team/bundle", version: "1.0.0", projects: [{ id: "source", name: "来源" }],
    sources: { source: { packageName: "@team/source", packageVersion: "1.0.0", selectionMode, components: { complete: true, items } } },
    selection: selected ? { source: items.map(item => item.id) } : {}, sourceSearch: "", displayName: row => row.name,
    missing: [], issues: [], chosen: null, busy, toggleSource() {},
    discovery: { view: "installed" }, sourceCode: [],
  }));
}

for (const mode of ["entries", "whole"]) {
  test(`a single ${mode} source has one checkbox inside its component card`, () => {
    const html = markup(mode, 1, true);
    expect(html.match(/type="checkbox"/g)).toHaveLength(1);
    expect(html).not.toContain("mp-select-all");
    expect(html).toMatch(/class="mp-component-option is-selected"><input[^>]*checked=""/);
  });
}

test("multiple independently selectable entries keep all and individual checkboxes", () => {
  const html = markup("entries", 2);
  expect(html.match(/type="checkbox"/g)).toHaveLength(3);
  expect(html).toContain("mp-select-all");
});

test("linked multiple entries keep one whole-source selector and cannot be selected individually", () => {
  const html = markup("whole", 2);
  expect(html.match(/type="checkbox"/g)).toHaveLength(1);
  expect(html).toContain("mp-select-all");
});

test("single-source selectors remain disabled during distribution checks", () => {
  for (const mode of ["entries", "whole"]) expect(markup(mode, 1, true, true)).toMatch(/type="checkbox"[^>]*disabled=""/);
});
