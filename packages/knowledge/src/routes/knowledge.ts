import { Elysia, t } from "elysia";
import { z } from "zod";
import { IdentityError } from "@mothership/identity";
import { PublicationError, requirePublicationPermission, uuid } from "@mothership/publications";
import { KnowledgeError, type KnowledgeDependencies } from "../types";
import type { createKnowledgeService } from "../services/knowledge";
import type { createKnowledgeRuntime } from "../services/runtime";

const fileLimit = 50 * 1024 * 1024, requestLimit = 3 * 1024 * 1024;
const root = "/api/knowledge", params = t.Object({ id: uuid }), documentParams = t.Object({ id: uuid, documentId: t.String({ minLength: 1, maxLength: 160, pattern: "^[a-zA-Z0-9_-]+$" }) });
const nativeId = z.string().min(1).max(160).regex(/^[a-zA-Z0-9_-]+$/), requestId = z.uuid(), revision = z.number().int().min(1);
const textInput = { title: z.string().trim().min(1).max(500), content: z.string().min(1).max(2_000_000), requestId };
const groupPolicy = z.strictObject({ revision, policy: z.strictObject({
  sourceId: z.uuid(), kind: z.enum(["group", "department"]), externalId: z.string().min(1).max(160),
}).nullable() });
const schemas = {
  create: z.strictObject({ name: z.string().trim().min(1).max(120), description: z.string().max(4000).optional(), templateId: nativeId.optional(), requestId }),
  associate: z.strictObject({ knowledgeBaseId: nativeId, requestId }),
  patch: z.strictObject({ revision, baseline: z.strictObject({ name: z.string(), description: z.string() }), name: z.string().trim().min(1).max(120).optional(), description: z.string().max(4000).optional() }).refine(value => value.name !== undefined || value.description !== undefined),
  organizations: z.strictObject({ revision, organizationIds: z.array(z.uuid()).max(10_000).nullable(), userIds: z.array(z.string().min(1).max(256)).max(10_000).optional() }),
  enabled: z.strictObject({ revision, enabled: z.boolean() }), revision: z.strictObject({ revision }), request: z.strictObject({ requestId }),
  text: z.strictObject(textInput), url: z.strictObject({ requestId, url: z.url().max(2048).refine(value => ["http:", "https:"].includes(new URL(value).protocol)) }),
  textUpdate: z.strictObject({ ...textInput, stamp: z.string().min(1).max(4096) }),
  resolve: z.strictObject({ revision, decision: z.enum(["verified", "abandon"]), upstreamId: nativeId.optional(),
    originalStamp: z.string().regex(/^[a-f0-9]{64}$/).optional(), deleteTasksSettled: z.literal(true).optional() }),
  search: z.strictObject({ query: z.string().trim().min(1).max(2000) }),
};
/** Parses untrusted JSON without echoing uploaded content, credentials or schema diagnostics. */
async function input<S extends z.ZodType>(request: Request, schema: S): Promise<z.infer<S>> {
  if (request.headers.get("Content-Type")?.split(";")[0]?.trim().toLowerCase() !== "application/json")
    throw new KnowledgeError(415, "JSON required", "knowledge_json_required");
  if (Number(request.headers.get("Content-Length")) > requestLimit) throw new KnowledgeError(413, "Request is too large", "knowledge_size_limit", { maxBytes: requestLimit });
  const bytes = await request.bytes();
  if (bytes.byteLength > requestLimit) throw new KnowledgeError(413, "Request is too large", "knowledge_size_limit", { maxBytes: requestLimit });
  let value: unknown;
  try { value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
  catch { throw new KnowledgeError(400, "Invalid knowledge request", "knowledge_request_invalid"); }
  const result = schema.safeParse(value);
  if (!result.success) throw new KnowledgeError(422, "Invalid knowledge request", "knowledge_request_invalid");
  return result.data;
}

/** Administration uses the current identity actor; runtime accepts only workspace bearer access. */
export function createKnowledgeRoutes(deps: KnowledgeDependencies, service: ReturnType<typeof createKnowledgeService>, runtime: ReturnType<typeof createKnowledgeRuntime>) {
  const actor = async (request: Request) => {
    if (!["GET", "HEAD"].includes(request.method)) {
      const origin = request.headers.get("Origin");
      if (!origin || origin !== (deps.consoleOrigin ?? new URL(request.url).origin)) throw new KnowledgeError(403, "Trusted origin required", "knowledge_origin_invalid");
    }
    const current = await deps.identity.actor(request.headers); if (!current) throw new KnowledgeError(401, "Sign in required", "sign_in_required"); requirePublicationPermission(current, "knowledge.read"); return current;
  };
  const fileInput = async (request: Request) => {
    if (Number(request.headers.get("Content-Length")) > fileLimit) throw new KnowledgeError(413, "File is too large", "knowledge_size_limit", { maxBytes: fileLimit });
    if (!request.headers.get("Content-Type")?.startsWith("multipart/form-data;")) throw new KnowledgeError(415, "Multipart form required", "knowledge_multipart_required");
    let form: FormData; try { form = await request.formData(); } catch { throw new KnowledgeError(400, "Invalid upload", "knowledge_upload_invalid"); }
    const file = form.get("file"), token = form.get("requestId");
    if (!(file instanceof File) || !file.size || file.size > fileLimit || !requestId.safeParse(token).success || form.getAll("file").length !== 1) throw new KnowledgeError(422, "Provide one file and a valid request ID", "knowledge_upload_required");
    return { file, requestId: token as string };
  };
  return new Elysia({ name: "mothership.knowledge" })
    .onError(({ error, status, code }) => {
      if (error instanceof KnowledgeError || error instanceof PublicationError || error instanceof IdentityError) return status(error.status, {
        error: error.message, ...("code" in error && error.code ? { code: error.code } : {}),
        ...(error instanceof KnowledgeError && error.params ? { params: error.params } : {}),
      });
      if (code === "VALIDATION") return status(422, { error: "Invalid knowledge request", code: "knowledge_request_invalid" });
      return status(503, { error: "Knowledge operation unavailable", code: "upstream_unavailable" });
    })
    .get(root + "/service", async ({ request }) => { await actor(request); return service.status(); })
    .get(root, async ({ request }) => service.list(await actor(request)))
    .get(root + "/catalog", async ({ request }) => service.catalog(await actor(request)))
    .post(root, async ({ request }) => service.create(await actor(request), await input(request, schemas.create)), { parse: "none" })
    .post(root + "/associate", async ({ request }) => service.associate(await actor(request), await input(request, schemas.associate)), { parse: "none" })
    .post(root + "/native", async ({ request }) => service.native(await actor(request)), { parse: "none" })
    .get(root + "/:id", async ({ request, params: { id } }) => service.entry(await actor(request), id), { params })
    .get(root + "/:id/group-policy", async ({ request, params: { id } }) => service.groupPolicy(await actor(request), id), { params })
    .post(root + "/:id/group-policy/preview", async ({ request, params: { id } }) =>
      service.groupPolicy(await actor(request), id, await input(request, groupPolicy)), { params, parse: "none" })
    .put(root + "/:id/group-policy", async ({ request, params: { id } }) =>
      service.groupPolicy(await actor(request), id, await input(request, groupPolicy.extend({ previewId: z.uuid() }))), { params, parse: "none" })
    .patch(root + "/:id", async ({ request, params: { id } }) => service.patch(await actor(request), id, await input(request, schemas.patch)), { params, parse: "none" })
    .patch(root + "/:id/organizations", async ({ request, params: { id } }) => { const admin = await actor(request), body = await input(request, schemas.organizations); return service.setOrganizations(admin, id, body.organizationIds, body.revision, body.userIds); }, { params, parse: "none" })
    .patch(root + "/:id/enabled", async ({ request, params: { id } }) => { const admin = await actor(request), body = await input(request, schemas.enabled); return service.setEnabled(admin, id, body.enabled, body.revision); }, { params, parse: "none" })
    .delete(root + "/:id", async ({ request, params: { id } }) => service.remove(await actor(request), id, (await input(request, schemas.revision)).revision), { params, parse: "none" })
    .post(root + "/:id/native", async ({ request, params: { id } }) => service.native(await actor(request), id), { params, parse: "none" })
    .get(root + "/:id/references", async ({ request, params: { id } }) => service.references(await actor(request), id), { params })
    .post(root + "/:id/impact", async ({ request, params: { id } }) => { const admin = await actor(request), body = await input(request, schemas.organizations); return service.impact(admin, id, body.organizationIds, body.revision, body.userIds); }, { params, parse: "none" })
    .get(root + "/:id/events", async ({ request, params: { id } }) => service.history(await actor(request), id), { params })
    .get(root + "/:id/operations", async ({ request, params: { id } }) => (await service.operations(await actor(request), id)).items, { params })
    .get(root + "/:id/operations/:operationId", async ({ request, params: { id, operationId } }) => service.reviewOperation(await actor(request), id, operationId), { params: t.Object({ id: uuid, operationId: uuid }) })
    .post(root + "/:id/operations/:operationId/resolve", async ({ request, params: { id, operationId } }) => service.resolveOperation(await actor(request), id, operationId, await input(request, schemas.resolve)), { params: t.Object({ id: uuid, operationId: uuid }), parse: "none" })
    .get(root + "/:id/documents", async ({ request, params: { id }, query }) => {
      const parsed = z.object({ page: z.coerce.number().int().min(1).max(20_000).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(20), query: z.string().max(200).optional(), status: z.enum(["", "ready", "processing", "failed", "deleting"]).optional() }).safeParse(query);
      if (!parsed.success) throw new KnowledgeError(422, "Invalid document query", "knowledge_query_invalid"); return service.documents(await actor(request), id, parsed.data);
    }, { params })
    .get(root + "/:id/documents/:documentId", async ({ request, params: { id, documentId }, query }) => service.preview(await actor(request), id, documentId, query.cursor, query.referenceId), { params: documentParams, query: t.Object({ cursor: t.Optional(t.String({ maxLength: 4096 })), referenceId: t.Optional(t.String({ maxLength: 4096 })) }) })
    .get(root + "/:id/documents/:documentId/text", async ({ request, params: { id, documentId } }) => service.textDraft(await actor(request), id, documentId), { params: documentParams })
    .post(root + "/:id/documents/files", async ({ request, params: { id } }) => service.documentWrite(await actor(request), id, "file", await fileInput(request)), { params, parse: "none" })
    .post(root + "/:id/documents/text", async ({ request, params: { id } }) => service.documentWrite(await actor(request), id, "text", await input(request, schemas.text)), { params, parse: "none" })
    .post(root + "/:id/documents/url", async ({ request, params: { id } }) => service.documentWrite(await actor(request), id, "url", await input(request, schemas.url)), { params, parse: "none" })
    .delete(root + "/:id/documents/:documentId", async ({ request, params: { id, documentId }, status }) => {
      const result = await service.documentWrite(await actor(request), id, "delete", { ...await input(request, schemas.request), documentId });
      return "processing" in result && result.processing ? status(202, result) : result;
    }, { params: documentParams, parse: "none" })
    .post(root + "/:id/documents/:documentId/retry", async ({ request, params: { id, documentId } }) => service.documentWrite(await actor(request), id, "retry", { ...await input(request, schemas.request), documentId }), { params: documentParams, parse: "none" })
    .post(root + "/:id/documents/:documentId/replace", async ({ request, params: { id, documentId }, status }) => {
      const result = await service.documentWrite(await actor(request), id, "replace", { ...await fileInput(request), documentId });
      return "processing" in result && result.processing ? status(202, result) : result;
    }, { params: documentParams, parse: "none" })
    .patch(root + "/:id/documents/:documentId/text", async ({ request, params: { id, documentId } }) => service.documentWrite(await actor(request), id, "text-update", { ...await input(request, schemas.textUpdate), documentId }), { params: documentParams, parse: "none" })
    .post(root + "/:id/search", async ({ request, params: { id } }) => service.search(await actor(request), id, (await input(request, schemas.search)).query), { params, parse: "none" })
    .all("/api/v1/runtime/knowledge/:id", ({ request, params: { id } }) => runtime.request(request, id), { params, parse: "none" });
}
