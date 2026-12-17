import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { entries } from "../business-navigation";
import { currentLanguage, languages, selectLanguage } from "@mothership/ui/i18n";
import { checkSource } from "../../../../scripts/check-i18n";

test("rejects user-facing literals in JSX, feedback, and native DSH panels", () => {
  for (const source of [
    "<Button>新增成员</Button>", "<Button>Add member</Button>", '<Input placeholder="Search"/>',
    '<a aria-label={active ? "Disable" : "Enable"}/>', '<Title>{ready && "Ready"}</Title>',
    '<>{`Hello ${name}`}</>', 'modal.confirm({ title: "Confirm deletion" })', 'message.error("Save failed")',
    'const options = [{ label: "Active", value: "active" }]', 'const text = "仅中文"',
  ]) expect(checkSource("page.tsx", source).length, source).toBeGreaterThan(0);
  for (const source of [
    'h("button", null, "Restart")', 'h("input", { placeholder: "输入名称" })',
    'React.createElement("span", null, "Reconnect")', 'h(Button, { "aria-label": "Refresh" })',
  ]) expect(checkSource("panel.mjs", source)[0], source).toContain("panel.mjs:1:");
});

test("rejects eager translation but allows live getters and rendering", () => {
  for (const source of ['const name = translate("common.save")', 'const menu = [{ label: msg("restart") }]',
    'const options = statuses.map(key => ({ label: translate(key) }))'])
    expect(checkSource("page.ts", source)[0], source).toContain("module initialization");
  expect(checkSource("page.tsx", `
    const menu = { get title() { return translate("common.save"); } };
    const View = () => <Button>{t("common.save")}</Button>;
    function Panel() { return h("button", null, msg("restart")); }
  `)).toEqual([]);
});

test("allows identifiers, code samples, protocol names and user data", () => {
  expect(checkSource("page.tsx", `
    // 中文注释
    const path = "/api/members";
    message.destroy("upload-progress");
    const View = () => <Form.Item name="member" label="API Key" classNames={{ label: "member-label" }}>
      <Input placeholder="name@company.com" aria-label={t("identity.inviteMember")}/>
      <span>{role === "admin" ? name : org.title}</span>
      <code>SHA-256</code><span>v{version}</span>
    </Form.Item>;
  `)).toEqual([]);
});

test("console and enterprise workbench copy lives in the translation catalogs", async () => {
  const root = resolve(import.meta.dir, "../../../..");
  const sources = ["app/web/src", "packages/ui/src", "packages/*/web",
    "packages/dsh-integration/image/{appearance,plugins,resources}"];
  const failures: string[] = [];
  for (const source of sources) {
    let scanned = 0;
    const glob = new Bun.Glob(source + "/**/*.{ts,tsx,mjs}");
    for await (const file of glob.scan(root)) {
      if (file === "packages/ui/src/i18n/registry.ts" || /\/(?:__tests__|opensandbox-cluster|node_modules)\//.test(file)) continue;
      failures.push(...checkSource(file, await Bun.file(resolve(root, file)).text()));
      scanned++;
    }
    expect(scanned, source).toBeGreaterThan(0);
  }
  expect(failures).toEqual([]);
});

test("changing language resolves navigation again without changing route or permission metadata", () => {
  const before = currentLanguage();
  try {
    const actions = entries["/members"].actions;
    expect(languages.map(l => l.code)).toContain("en-US");
    selectLanguage("en-US");
    expect(entries["/members"].label).toBe("Members");
    selectLanguage("zh-CN");
    expect(entries["/members"].label).toBe("成员管理");
    expect(entries["/members"].actions).toBe(actions);
  } finally {
    selectLanguage(before);
  }
});
