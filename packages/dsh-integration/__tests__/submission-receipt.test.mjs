import { expect, test } from "bun:test";
import { buildSync } from "esbuild";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(new URL("../../../app/package.json", import.meta.url));
const { createElement: h } = require("react");
const { renderToStaticMarkup: render } = require("react-dom/server");
const row = {
  id: crypto.randomUUID(), name: "Text counter", packageName: "@local/text-counter-demo", packageVersion: "1.0.0",
  submittedAt: "2026-12-22T12:14:08Z", notes: "Private notes", status: "pending",
};
function views() {
  const { outputFiles } = buildSync({
    entryPoints: [fileURLToPath(new URL("../image/plugins/views/submission-receipt.mjs", import.meta.url))],
    bundle: true, format: "cjs", platform: "node", external: ["react"], write: false,
  });
  const mod = { exports: {} };
  new Function("require", "module", "exports", outputFiles[0].text)(require, mod, mod.exports);
  return mod.exports;
}

test("chat receipt is a compact button, with no ID, package or private notes", () => {
  const { CompactReceipt } = views();
  const html = render(h(CompactReceipt, { row, open: () => {} }));
  for (const text of ["<button", "Text counter", "v1.0.0", "20:14", "待审核", "已投稿"]) expect(html).toContain(text);
  for (const text of [row.id, row.notes, row.packageName]) expect(html).not.toContain(text);
});

test("sidebar details display copyable identity, time and notes and distinguish submission from approval", () => {
  const { ReceiptDetails } = views();
  for (const [status, label] of Object.entries({ pending: "待审核", rejected: "已驳回", withdrawn: "已撤回", published: "已发布" })) {
    const html = render(h(ReceiptDetails, { row: { ...row, status } }));
    for (const text of [row.id, "复制投稿编号", "20:14:08", row.notes, row.packageName, label]) expect(html).toContain(text);
    expect(html.includes("投稿成功")).toBe(status === "pending");
  }
  const empty = render(h(ReceiptDetails, { row: { ...row, notes: "" } }));
  expect(empty).not.toContain("投稿备注");
});
