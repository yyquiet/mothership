import { expect, test } from "bun:test";
import { createWorkspaceService } from "../workspaces";

/** Exercises the ownership boundary with no Cluster mutations or database writes available. */
function fixture(runtimeAvailable = true) {
  const row = { id: "workspace", organizationId: "org", memberId: "member", state: "ready", retained: false,
    persistent: true, poolId: "pool", nodeId: "node", nodeRoot: "/workspaces", nodeTarget: "node",
    operation: null as string | null, instanceId: "instance", providerId: "native", expiresAt: new Date(Date.now() + 600000), nativeExpiresAt: null };
  const actor = { userId: "user", name: "Member", email: "member@example.test", platformAdmin: false };
  const member = { id: row.memberId, organizationId: row.organizationId, permissions: { "workspace.open": "self" } as Record<string, string> };
  const deps = { runtimeAvailable, cluster: { get: async () => null }, identity: {
    activeMember: async () => member,
    requireOrg: async () => ({ active: true }),
    membership: async (_org: string, user: string) => ({ id: user === "user" ? "member" : "other", organizationId: "org", permissions: { "workspace.open": "self" } }),
  } } as unknown as Parameters<typeof createWorkspaceService>[0];
  const repo = { byInstance: async () => row, read: async (id: string, org: string) => id === row.id && org === row.organizationId ? row : null } as unknown as Parameters<typeof createWorkspaceService>[1];
  const service = createWorkspaceService(deps, repo, {} as Parameters<typeof createWorkspaceService>[2], async task => task());
  return { row, actor, member, service };
}

test("an owned workspace keeps its access while its original runtime restarts", async () => {
  const f = fixture();
  expect((await f.service.ownedConnection(f.actor, "org", "workspace"))?.target?.instanceId).toBe("instance");
  f.row.state = "starting";
  f.row.operation = "restart";
  expect(await f.service.ownedConnection(f.actor, "org", "workspace")).toEqual({ target: null });
  expect(await f.service.ownedTarget(f.actor, "org", "workspace")).toBeNull();
});

test("connection status never exposes another member or another organization's workspace", async () => {
  const f = fixture();
  expect(await f.service.ownedConnection({ ...f.actor, userId: "other" }, "org", "workspace")).toBeNull();
  expect(await f.service.ownedConnection(f.actor, "different-org", "workspace")).toBeNull();
});

test("losing workspace.open denies the installed plugin host even with active membership", async () => {
  const { service, member } = fixture();
  expect((await service.runtimeBinding("instance"))?.memberActive).toBe(true);
  member.permissions = {};
  expect((await service.runtimeBinding("instance"))?.memberActive).toBe(false);
  expect(await service.runtimeScope("instance")).toBeNull();
});

test("restart without a configured runtime is rejected before replacing a healthy instance", async () => {
  const { service, row, actor } = fixture(false);
  const admin = { ...actor, permissions: { "workspace.restart": "all" as const } };
  await expect(service.perform(admin, "org", "workspace", "restart")).rejects.toThrow("平台未配置云端工作台运行包");
  expect(row).toMatchObject({ state: "ready", operation: null, instanceId: "instance" });
});
