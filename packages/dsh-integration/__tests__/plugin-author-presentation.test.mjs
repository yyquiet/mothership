import { expect, test } from "bun:test";

async function presenter() {
  const module = await import("../image/plugins/views/author-presentation.mjs").catch(() => ({}));
  expect(typeof module.selectedAuthorComponents).toBe("function");
  return module;
}

test("selected component summary retains missing members and uses full native entry names", async () => {
  const { selectedAuthorComponents } = await presenter();
  const rows = selectedAuthorComponents({ "workspace/one": ["entry#a", "gone"] }, {
    "workspace/one": { packageName: "@team/one", packageVersion: "2.0.0", components: { items: [{ id: "entry#a", name: "完整组件名称", packageVersion: "2.0.0" }] } },
  }, { items: [{ id: "entry#a", packageVersion: "1.0.0" }, { id: "gone", name: "旧组件", packageVersion: "1.1.0" }] });
  expect(rows).toMatchObject([
    { projectId: "workspace/one", id: "entry#a", name: "完整组件名称", packageVersion: "2.0.0", previousVersion: "1.0.0", missing: false },
    { projectId: "workspace/one", id: "gone", name: "旧组件", previousVersion: "1.1.0", missing: true },
  ]);
});

test("source check states never claim complete Bundle success from a basic source check", async () => {
  const { authorSourceCheckState } = await presenter();
  expect(typeof authorSourceCheckState).toBe("function");
  expect(authorSourceCheckState({ source: {}, checked: false })).toEqual({ label: "基础检查通过", kind: "success" });
  expect(authorSourceCheckState({ source: {}, checked: true })).toEqual({ label: "完整包检查通过", kind: "success" });
  expect(authorSourceCheckState({ source: {}, issue: {}, busy: false })).toEqual({ label: "未通过", kind: "error" });
  expect(authorSourceCheckState({ source: null, busy: false })).toEqual({ label: "未完成", kind: "warning" });
  expect(authorSourceCheckState({ source: null, busy: true })).toEqual({ label: "检查中", kind: "warning" });
});

test("complete-context success belongs only to source entries included in the inspected composition", async () => {
  const { authorSourceIsChecked } = await presenter();
  expect(typeof authorSourceIsChecked).toBe("function");
  const checked = { composition: [{ projectId: "workspace/a", entryIds: ["a"] }] };
  expect(authorSourceIsChecked(checked, "workspace/a", ["a"])).toBe(true);
  expect(authorSourceIsChecked(checked, "workspace/b", ["b"])).toBe(false);
  expect(authorSourceIsChecked(checked, "workspace/a", ["a", "unselected"])).toBe(false);
  expect(authorSourceIsChecked(null, "workspace/a", ["a"])).toBe(false);
  expect(authorSourceIsChecked({ projectId: "installed/pkg" }, "installed/pkg", ["a"])).toBe(true);
});
