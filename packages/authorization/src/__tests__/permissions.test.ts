import { expect, test } from "bun:test";
import { accessScope, can, canMany, capabilities, mergePermissions, parseRoles, requirePermission } from "../index";

const roles = { roles: [
  { key: "admin", name: "Administrator", scope: "organization", permissions: [{ key: "member.*", scope: "organization" }] },
  { key: "member", name: "Member", scope: "organization", permissions: [{ key: "workspace.read", scope: "self" }] },
  { key: "auditor", name: "Auditor", scope: "organization", permissions: [{ key: "member.read", scope: "organization" }] },
  { key: "platform_admin", name: "Root", scope: "platform", permissions: [{ key: "*", scope: "all" }] },
] };

test("module and global wildcard expansion stay inside the allowed action catalog", () => {
  const [admin, , , root] = parseRoles(roles);
  expect(admin.permissions["member.assign"]).toBe("organization");
  expect(admin.permissions["user.read"]).toBeUndefined();
  expect(root.permissions["user.read"]).toBe("all");
  expect(can(root, "unregistered.read")).toBe(false);
  expect(accessScope(root, "skill.use")).toEqual({ scope: "all", requiresGrant: true });
  expect(can({ ...root, id: "one" }, "workspace.open", { ownerMemberId: "two" })).toBe(false);
});

test("read-only access cannot leak across tenants or assign roles", () => {
  const catalog = parseRoles(roles);
  const actor = { ...catalog[2], organizationId: "A" };
  expect(canMany(actor, ["member.read", "member.update", "member.assign"])).toEqual([true, false, false]);
  expect(can(catalog[2], "member.read", { organizationId: "B" })).toBe(false);
  expect(can(actor, "member.read", { organizationId: "B" })).toBe(false);
  expect(capabilities(actor, catalog).assignableRoles).toEqual([]);
  expect(() => requirePermission(actor, "user.update")).toThrow();
});

test("self requires matching ownership and role union chooses the widest range per action", () => {
  const [, member] = parseRoles(roles);
  const actor = { ...member, id: "one", organizationId: "A" };
  expect(can(actor, "workspace.read")).toBe(false);
  expect(can(actor, "workspace.read", { ownerMemberId: "one" })).toBe(true);
  expect(can(actor, "workspace.read", { ownerMemberId: "two" })).toBe(false);
  const permissions = mergePermissions({ "workspace.read": "organization" }, member.permissions);
  expect(can({ ...actor, permissions }, "workspace.read", { ownerMemberId: "two" })).toBe(true);
});

test("invalid role configuration fails before deployment", () => {
  const grant = (key: string, scope = "organization") => ({ key, scope });
  for (const permissions of [
    [grant("missing.*")], [grant("member.unknown")], [grant("user.read")], [grant("workspace.read", "all")],
    [grant("member.read", "self")], [grant("member.*"), grant("member.read")], [grant("member.*", "invalid")],
  ]) expect(() => parseRoles({ roles: [{ ...roles.roles[0], permissions }] })).toThrow();
  expect(() => parseRoles({ roles: [roles.roles[0], roles.roles[0]] })).toThrow();
});

test("default member lifecycle actions and administrator boundaries stay separate", async () => {
  const config = await Bun.file(new URL("../../config/roles.yaml", import.meta.url)).text();
  const catalog = parseRoles(Bun.YAML.parse(config));
  const scoped = (key: string) => ({ ...catalog.find(role => role.key === key)!, id: "one", organizationId: "org" });
  const self = { ownerMemberId: "one" }, other = { ownerMemberId: "two" };
  expect(can(scoped("member"), "organizationExtension.manage")).toBe(false);
  expect(can(scoped("admin"), "organizationExtension.manage")).toBe(true);
  expect(can(scoped("admin"), "extension.configure")).toBe(false);
  expect(can(scoped("member"), "workspace.start", self)).toBe(true);
  expect(can(scoped("member"), "workspace.start", other)).toBe(false);
  for (const action of ["workspace.stop", "workspace.restart", "workspace.retry", "workspace.delete"]) {
    expect(can(scoped("member"), action, self)).toBe(false);
    expect(can(scoped("admin"), action, other)).toBe(true);
  }
  for (const action of ["workspace.open", "workbench.manage"]) {
    expect(can(scoped("platform_admin"), action, other)).toBe(false);
    expect(can(scoped("admin"), action, other)).toBe(false);
    expect(can(scoped("member"), action, self)).toBe(true);
  }
  for (const resource of ["model", "skill", "mcp", "knowledge", "agent", "plugin"]) {
    expect(accessScope(scoped("member"), resource + ".use")?.requiresGrant).toBe(true);
    expect(can(scoped("admin"), resource + ".grant")).toBe(false);
  }
  expect(can({ userId: "profile-only" }, "user.read")).toBe(false);
});

test("denials use the shared code and malformed role configuration carries a specific operator reason", () => {
  const role = roles.roles[0];
  const grant = (key: string, scope = "organization") => ({ key, scope });
  const configuration = (...permissions: object[]) => ({ roles: [{ ...role, permissions }] });
  for (const [input, code] of [
    [null, "AUTHORIZATION_CONFIG_INVALID"],
    [{ roles: [role, role] }, "AUTHORIZATION_ROLE_INVALID"],
    [configuration(grant("member.read", "all")), "AUTHORIZATION_SCOPE_INVALID"],
    [configuration(grant("user.update")), "AUTHORIZATION_ACTION_INVALID"],
    [configuration(grant("member.*"), grant("member.read")), "AUTHORIZATION_ACTION_DUPLICATE"],
  ] as const) {
    expect(() => parseRoles(input)).toThrow(expect.objectContaining({ code }));
  }
  expect(() => requirePermission({ permissions: { "member.read": "organization" }, organizationId: "a" },
    "member.read", { organizationId: "b" })).toThrow(expect.objectContaining({ code: "PERMISSION_DENIED" }));
});

test("standalone export is independent from submission and limited to the configured organization", async () => {
  const member = { organizationId: "a", permissions: { "plugin.export": "organization" as const } };
  expect(can(member, "plugin.export", { organizationId: "a" })).toBe(true);
  expect(can(member, "plugin.export", { organizationId: "b" })).toBe(false);
  expect(can(member, "plugin.submit")).toBe(false);
  expect(can({ ...member, permissions: { "plugin.submit": "organization" } }, "plugin.export")).toBe(false);
  const roles = parseRoles(Bun.YAML.parse(await Bun.file(new URL("../../config/roles.yaml", import.meta.url)).text()));
  for (const role of roles.filter(r => r.permissions["plugin.submit"]))
    expect(role.permissions["plugin.export"]).toBe(role.permissions["plugin.submit"]);
});
