import { expect, test } from "bun:test";
import { buildSync } from "esbuild";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
const require = createRequire(new URL("../../../app/package.json", import.meta.url));
const output = buildSync({ entryPoints: [fileURLToPath(new URL("../image/plugins/views/author-issues.mjs", import.meta.url))], bundle: true, format: "cjs", platform: "node", external: ["react"], write: false });
const module = { exports: {} };
new Function("require", "module", "exports", output.outputFiles[0].text)(require, module, module.exports);
const { authorIssueDescription } = module.exports;

test("aggregate and individual diagnostics have distinct React keys even with one issue", () => {
  const element = module.exports.AuthorIssues({ issues: [{ scope: "source", code: "missing-entry", projectId: "workspace/reader" }], busy: false, recheck() {}, context: {} });
  const children = element.props.children.flat().filter(Boolean);
  expect(new Set(children.map(child => child.key)).size).toBe(children.length);
});

test("copyable diagnosis carries the selected Bundle and source component metadata", () => {
  const description = authorIssueDescription({ scope: "source", code: "missing-entry", projectId: "workspace/reader" }, {
    name: "合同助手", packageName: "@team/contracts", packageVersion: "2.0.0",
    sources: { "workspace/reader": { packageName: "@team/reader", packageVersion: "1.2.0", components: { items: [{ name: "合同提取" }] } } },
  });
  expect(description.copyText).toContain("整包目标：合同助手 · @team/contracts@2.0.0");
  expect(description.copyText).toContain("组件：合同提取");
  expect(description.copyText).toContain("包名：@team/reader");
  expect(description.copyText).toContain("版本：1.2.0");
});

test("a single source failure shows the actual problem instead of a generic aggregate instruction", () => {
  const tree = module.exports.AuthorIssues({ issues: [{ scope: "source", code: "open-dependency", projectId: "installed/@local/reader",
    diagnostic: { rule: "unsupported-module-loader", file: "client.viewer.js", line: 5, column: 352 } }], context: {}, recheck() {} });
  const children = tree.props.children.flat().filter(Boolean);
  const diagnostic = children.find(child => child.props?.value);
  expect(diagnostic.props.value.title).toBe("暂不支持这种模块加载器用法");
  expect(diagnostic.props.value.location).toBe("client.viewer.js:5:352");
  expect(diagnostic.props.value.copyText).toContain("规则：unsupported-module-loader");
});

test("copyable remediation includes source lookup instructions and the original detailed loader rule", () => {
  const info = authorIssueDescription({ scope: "source", code: "open-dependency", projectId: "installed/@local/reader",
    diagnostic: { rule: "unsupported-module-loader", file: "client.viewer.js", line: 5, column: 352 } }, {
    sources: { "installed/@local/reader": { name: "文档预览", packageName: "@local/reader", packageVersion: "1.0.0" } },
  });
  for (const text of ["插件包名：@local/reader", "项目：文档预览", "package.json 中 name", "位置：client.viewer.js:5:352", "原因：", "修复建议：", "require.async"])
    expect(info.copyText).toContain(text);
});
