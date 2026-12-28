import { expect, test } from "bun:test";
import { pack, unpack, z, validateGroupSet, type Manifest } from "../index";

const base = { name: "示例", key: "demo", version: "1.0.0" };
const page = { key: "reports", title: "报表" };
const group = { key: "reports", title: "报表", icon: "FileTextOutlined", order: 50 };
const web = "export function register(){}";
const resource = { key: "report", title: "模板", protocol: 1, fields: {}, inputs: {}, tool: "report", description: "生成报表" };
function check({ key = base.key, ...data }: Record<string, unknown>) {
  return unpack(pack({ ...base, key: String(key), contributes: { pages: [page], ...data } }, undefined, web)).manifest;
}
test("省略分组和显式选择顶层有不同含义", () => {
  const plain = check({});
  expect(Object.hasOwn(plain, "groups")).toBe(false);
  expect(Object.hasOwn(plain.pages[0]!, "group")).toBe(false);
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
      { ...base, contributes: { pages: [page], resources: keys.map((key, i) => ({ ...resource, key: "r" + i, pageKey: key })) } },
      "export function activate(){}",
      web,
    );
  expect(() => bind(["no"])).toThrow("导航");
  expect(() => bind(["reports", "reports"])).toThrow("导航");
  expect(unpack(bind(["reports"])).manifest.resources[0]?.pageKey).toBe("reports");
});

test("新入口不允许降级配置写入或替换资源页的权限", () => {
  const plain = check({ groups: [group] });
  expect(plain.pages[0]).toEqual({ ...page, requires: [] });
  const work = { ...page, area: "work", access: "authenticated" };
  expect(check({ groups: [group], pages: [{ ...work, group: group.key }] }).pages[0].area).toBe("work");
  expect(() => check({ pages: [{ ...work, group: "resources" }] })).toThrow("导航");
  expect(() => check({ slots: [{ ...page, at: "unknown" }] })).toThrow();
  for (const access of ["authenticated", "organization", "organizationAdmin"] as const) {
    expect(() => pack({ ...base, contributes: { pages: [{ ...page, access }], resources: [{ ...resource, pageKey: page.key }] } },
      "export function activate(){}", web)).toThrow("导航");
  }
});

test("挂载点共用顺序、图标、受众与附加权限，不能通过清单伪造上下文", () => {
  for (const at of ["knowledge.detail.tabs", "header.actions", "account.menu"] as const) {
    const slot: Manifest["slots"][number] = {
      ...page, at, order: 0, icon: "ReadOutlined", access: "organization", requires: ["member.read"],
    };
    expect(check({ slots: [slot] }).slots).toEqual([slot]);
    for (const invalid of [{ order: 0.5 }, { icon: "external" }, { access: "guest" }, { knowledgeId: "other" }])
      expect(() => check({ slots: [{ ...slot, ...invalid }] })).toThrow();
  }
});

test("配置由宿主管理，拒绝自定义 PUT 和字段延迟生效", () => {
  const legacy = { key: "save", method: "PUT" as const, output: z.strictObject({}) };
  // @ts-expect-error 已移除自定义 PUT 操作
  expect(() => pack({ ...base, contributes: { operations: [legacy] } }, "export function activate(){}")).toThrow("operations");
  // @ts-expect-error 只支持保存后生效
  expect(() => pack({ ...base, config: { name: { title: "名称", type: "string", apply: "restart" } },
    contributes: { pages: [page] } }, undefined, web)).toThrow("config");
});
