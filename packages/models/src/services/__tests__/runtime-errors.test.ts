import { expect, test } from "bun:test";
import { createGatewayRuntime } from "../runtime";

/** A denied call must fail before opening an upstream connection. */
function runtime(options: { budget?: number; used?: number; paused?: boolean; credential?: boolean; owner?: boolean; model?: boolean } = {}) {
  const scope = { organizationId: "org", memberId: "member" };
  const row = { id: "credential", workspaceRef: "workspace", ...scope, accountId: "user", generation: "generation", revoked: false };
  const repository = { credential: async () => options.credential === false ? null : row };
  const management = { runtimeScope: async () => options.owner === false ? null : scope,
    directory: { member: async () => ({ userId: "user", generation: "generation" }) } };
  const quotas = { withAccount: async (_: unknown, callback: (context: unknown) => unknown) => callback({ row: { paused: !!options.paused }, budget: options.budget ?? 10, used: options.used ?? 0 }) };
  return createGatewayRuntime(repository as never, {} as never, management as never, {} as never, quotas as never,
    async () => options.model === false ? null : { id: "model", alias: "alias", activeRevision: 1 });
}
const request = () => new Request("http://localhost/api/v1/runtime/models/model/chat/completions", {
  method: "POST", headers: { Authorization: "Bearer fixture" }, body: JSON.stringify({ model: "alias", messages: [] }),
});
for (const options of [{ budget: 0 }, { used: 10 }]) test(`budget denial is a non-retryable quota error ${JSON.stringify(options)}`, async () => {
  await expect(runtime(options).complete(request(), "model", null)).rejects.toMatchObject({ status: 429, code: "insufficient_quota" });
});
test("pausing access remains distinct from exhaustion and true authentication failures", async () => {
  await expect(runtime({ paused: true }).complete(request(), "model", null)).rejects.toMatchObject({ status: 403, code: "mothership_account_paused" });
  await expect(runtime({ credential: false }).complete(request(), "model", null)).rejects.toMatchObject({ status: 401, code: "invalid_api_key" });
  await expect(runtime({ owner: false }).complete(request(), "model", null)).rejects.toMatchObject({ status: 403, code: "mothership_owner_inactive" });
  await expect(runtime({ model: false }).complete(request(), "model", null)).rejects.toMatchObject({ status: 403, code: "mothership_model_unavailable" });
});

test("native deletion retains only an inactive owner's credential hash and repeated refresh does not retry the deleted key", async () => {
  const row = { id: "known", workspaceRef: "workspace", accountId: "user", organizationId: "org", memberId: "member",
    encryptedKey: "encrypted", allowedModels: ["route"], revoked: false, blocked: false, syncPending: true };
  let nativeDeletes = 0;
  const repository = { credential: async () => row, credentials: async () => [row],
    updateCredential: async (_id: string, patch: object) => Object.assign(row, patch),
    removeCredential: async () => { throw new Error("Inactive ownership must remain recognizable"); } };
  const service = createGatewayRuntime(repository as never, { deleteKey: async () => { nativeDeletes++; } } as never,
    { runtimeScope: async () => null } as never, { open: () => "native-key" } as never, {} as never, async () => null);
  await expect(service.complete(request(), "model", null)).rejects.toMatchObject({ code: "mothership_owner_inactive" });
  await service.refresh();
  expect(row).toMatchObject({ revoked: true, encryptedKey: "", allowedModels: [], syncPending: false });
  await expect(service.complete(request(), "model", null)).rejects.toMatchObject({ status: 403, code: "mothership_owner_inactive" });
  await service.refresh();
  expect(nativeDeletes).toBe(1);
});
