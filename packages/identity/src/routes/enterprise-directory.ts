import { Elysia, t } from "elysia";
import { z } from "zod";
import { IdentityError, type Actor } from "../types";
import type { createEnterpriseDirectory } from "../services/enterprise-directory";

const root = "/api/enterprise-directories";
const params = t.Object({ id: t.String({ format: "uuid" }) });
const generation = t.String({ minLength: 1, maxLength: 256 });
const envelope = z.strictObject({ generation: z.string().min(1).max(256), snapshot: z.unknown() });

/** Bound the body before parsing, including chunked uploads without a declared size. */
async function snapshotInput(request: Request) {
  if (request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json")
    throw new IdentityError(415, "JSON required");
  if (!request.body) throw new IdentityError(400, "请提供快照");
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of request.body) {
    size += chunk.byteLength;
    if (size > 2 * 1024 * 1024 + 1024) throw new IdentityError(413, "目录快照不能超过 2 MiB");
    chunks.push(chunk);
  }
  try { return envelope.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)))); }
  catch { throw new IdentityError(422, "请检查目录请求格式"); }
}

/** Administration accepts a bounded complete snapshot, with the source selected only by the host URL. */
export function createEnterpriseDirectoryRoutes(directory: ReturnType<typeof createEnterpriseDirectory>,
  actor: (headers: Headers) => Promise<Actor | null>, baseURL: string) {
  const current = async (request: Request) => {
    if (request.method !== "GET" && request.headers.get("origin") !== new URL(baseURL).origin)
      throw new IdentityError(403, "Trusted origin required");
    const user = await actor(request.headers);
    if (!user) throw new IdentityError(401, "Sign in required");
    return user;
  };
  return new Elysia({ name: "mothership.identity.enterprise-directory" })
    .onError(({ error, status }) => {
      if (error instanceof IdentityError) return status(error.status, { error: error.message, ...(error.code ? { code: error.code } : {}) });
    })
    .get(root, async ({ request }) => directory.list(await current(request)))
    .get("/api/users/:id/enterprise-groups", async ({ request, params }) => directory.groups(await current(request), params.id),
      { params: t.Object({ id: t.String({ minLength: 1, maxLength: 160 }) }) })
    .put(root + "/:id/snapshot", async ({ request, params }) => {
      const actor = await current(request), body = await snapshotInput(request);
      return directory.update(actor, params.id, body.generation, "snapshot", body.snapshot);
    }, { params, parse: "none" })
    .post(root + "/:id/freeze", async ({ request, params, body }) => directory.update(await current(request), params.id, body.generation, "freeze"),
      { params, body: t.Object({ generation }) });
}
