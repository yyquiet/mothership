import { expect, test } from "bun:test";
import { pack, unpack, validateGroupSet } from "../index";

const base = { format: 1, key: "demo", version: "1.0.0", sdk: "^1.1.0" };
const page = { key: "reports", title: "报表" };
const group = { key: "reports", title: "报表", icon: "FileTextOutlined", order: 50 };
const web = "export function register(){}";
const resource = { key: "report", title: "模板", protocol: 1, fields: {}, inputs: {}, tool: "report", description: "生成报表" };
function check(data: object) {
  return unpack(pack({ ...base, pages: [page], ...data }, undefined, web)).manifest;
}
test("missing navigation fields preserve legacy ZIP bytes and null stays top-level", () => {
  const legacy = check({ sdk: "1.0.0" });
  expect(Object.hasOwn(legacy, "groups")).toBe(false);
  expect(Object.hasOwn(legacy.pages[0]!, "group")).toBe(false);
  expect(check({ pages: [{ ...page, group: null }] }).pages[0]!.group).toBe(null);
});
test("navigation rejects reserved, unknown, duplicate, unsafe and conflicting declarations", () => {
  for (const key of ["organization", "extensions", "resources"])
    expect(() => check({ groups: [{ ...group, key }] })).toThrow("导航");
  for (const field of [{ group: "missing" }, { group: "" }, { icon: "bogus" }, { order: 0.1 }])
    expect(() => check({ pages: [{ ...page, ...field }] })).toThrow();
  expect(() => check({ groups: [group, group] })).toThrow("导航");
  const a = check({ groups: [group], pages: [{ ...page, group: "reports" }] });
  const b = check({ key: "other", groups: [group] });
  expect(() => validateGroupSet([a, b])).not.toThrow();
  expect(() => validateGroupSet([a, check({ key: "other", groups: [{ ...group, title: "其他" }] })])).toThrow("title");
});
test("custom views must bind to a single local resource", () => {
  const bind = (keys: string[]) =>
    pack(
      { ...base, pages: [page], resources: keys.map((key, i) => ({ ...resource, key: "r" + i, pageKey: key })) },
      "export function activate(){}",
      web,
    );
  expect(() => bind(["no"])).toThrow("导航");
  expect(() => bind(["reports", "reports"])).toThrow("导航");
  expect(unpack(bind(["reports"])).manifest.resources[0]?.pageKey).toBe("reports");
});
