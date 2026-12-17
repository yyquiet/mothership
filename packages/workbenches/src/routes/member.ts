import { Elysia } from "elysia";
import { z } from "zod";
import { generation, pairingPurpose, targetOS, uuid } from "../../contracts";
import type { WorkbenchesDependencies } from "../services/catalog";
import type { createBindingService } from "../services/binding";
import type { createOperations } from "../services/operations";
import type { createCatalog } from "../services/catalog";
import { WorkbenchError } from "../services/types";
import { api, body, checkQuery, json, noContent, requestKey, validated } from "./http";

const base = "/api/organizations/:organizationId/workbenches" as const;
const name = z.string().trim().refine(value => Array.from(value).length >= 1 && Array.from(value).length <= 60 && !/\p{Cc}/u.test(value));
const createRequest = z.strictObject({ name, targetOS });
const issue = z.strictObject({ purpose: pairingPurpose, targetOS, expectedGeneration: generation, confirmRebind: z.literal(true).optional() })
  .refine(input => input.purpose === "initial" ? input.confirmRebind === undefined && input.expectedGeneration === 0 : input.confirmRebind === true && input.expectedGeneration > 0);
const connect = z.strictObject({
  returnTo: z.string().max(4096).optional(), expectedOriginId: uuid.optional(),
  mode: z.enum(["relay", "local"]).optional(), expectedGeneration: generation.min(1).optional(),
}).refine(input => (input.mode === "local") === (input.expectedGeneration !== undefined));
const restart = z.strictObject({ expectedGeneration: generation.min(1) });
const raw = { parse: "none" } as const;

/** Member operations share identity, origin validation and account binding with the control plane. */
export function memberRoutes(deps: WorkbenchesDependencies, binding: ReturnType<typeof createBindingService>,
  catalog: ReturnType<typeof createCatalog>, operations: ReturnType<typeof createOperations>) {
  async function session(request: Request, organizationId: string) {
    checkQuery(request);
    if (request.method !== "GET" && request.headers.get("Origin") !== deps.platformOrigin)
      throw new WorkbenchError(403, "INVALID_ORIGIN", "请从控制台发起此操作");
    const current = await deps.identity.actorSession(request.headers);
    if (!current) throw new WorkbenchError(401, "SIGN_IN_REQUIRED", "请先登录");
    return { ...current, owner: await binding.member(current.actor, validated(uuid, organizationId)) };
  }
  async function localOnly(request: Request, organizationId: string, rawId: string) {
    const current = await session(request, organizationId);
    const id = validated(uuid, rawId);
    await catalog.assertLocal(current.owner, current.actor, id);
    return { current, id };
  }
  async function handoff(request: Request, params: { organizationId: string; id: string; operationId: string }) {
    const current = await session(request, params.organizationId);
    return catalog.localHandoff(current, validated(uuid, params.id), validated(uuid, params.operationId), request.method === "DELETE");
  }
  async function update(request: Request, organizationId: string, rawId: string) {
    if (request.headers.has("Origin") && request.headers.get("Origin") !== deps.platformOrigin)
      throw new WorkbenchError(403, "INVALID_ORIGIN", "请从控制台发起此操作");
    const { current, id } = await localOnly(request, organizationId, rawId);
    return await catalog.updateLocal(request, current, id) ?? json(null);
  }
  return new Elysia({ name: "mothership.local-workbench.members" })
    .get(base, ({ request, params }) => api(async () => {
      const { owner, actor } = await session(request, params.organizationId);
      return json((await catalog.listOwned(owner, actor)).items);
    }))
    .get(`${base}/:id` as const, ({ request, params }) => api(async () => {
      const { owner, actor } = await session(request, params.organizationId);
      return json(await catalog.get(owner, actor, validated(uuid, params.id)));
    }))
    .post(`${base}/local` as const, ({ request, params }) => api(async () => {
      const current = await session(request, params.organizationId);
      const input = await body(request, createRequest);
      const result = await binding.create(current, requestKey(request), input.name, input.targetOS);
      return json(result.item, result.created ? 201 : 200);
    }), raw)
    .post(`${base}/:id/pairings` as const, ({ request, params }) => api(async () => {
      const { current, id } = await localOnly(request, params.organizationId, params.id);
      const result = await binding.reissue(current, id, requestKey(request), await body(request, issue));
      return json(result.item, result.created ? 201 : 200);
    }), raw)
    .post(`${base}/:id/connect` as const, ({ request, params }) => api(async () => {
      const { owner, actor } = await session(request, params.organizationId);
      const id = validated(uuid, params.id);
      const input = await body(request, connect, true);
      return catalog.connect(request, actor, owner, id, input);
    }), raw)
    .get(`${base}/:id/local-handoffs/:operationId` as const, ({ request, params }) => api(() => handoff(request, params)))
    .delete(`${base}/:id/local-handoffs/:operationId` as const, ({ request, params }) => api(() => handoff(request, params)), raw)
    .get(`${base}/:id/dsh-update` as const, ({ request, params }) => api(() => update(request, params.organizationId, params.id)))
    .post(`${base}/:id/dsh-update` as const, ({ request, params }) => api(() => update(request, params.organizationId, params.id)), raw)
    .post(`${base}/:id/restart` as const, ({ request, params }) => api(async () => {
      const { current, id } = await localOnly(request, params.organizationId, params.id);
      const input = await body(request, restart);
      const result = await operations.restart(current, id, requestKey(request), input.expectedGeneration);
      return json(result.operation, result.status, { Location: base.replace(":organizationId", current.owner.organizationId) + "/" + id + "/operations/" + result.operation.id });
    }), raw)
    .get(`${base}/:id/operations/:operationId` as const, ({ request, params }) => api(async () => {
      const { current, id } = await localOnly(request, params.organizationId, params.id);
      return json(await operations.get(current, id, validated(uuid, params.operationId)));
    }))
    .delete(`${base}/:id` as const, ({ request, params }) => api(async () => {
      const { current, id } = await localOnly(request, params.organizationId, params.id);
      await binding.remove(current, id);
      return noContent();
    }), raw);
}
