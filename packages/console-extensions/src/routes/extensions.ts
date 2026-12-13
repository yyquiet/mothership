import { Elysia } from "elysia";
import { z } from "zod";
import { can } from "@mothership/authorization";
import { maxBytes, sdkVersion } from "@mothership/console-sdk";
import { inspect, saveArchive } from "../services/archive";
import type { createRuntime } from "../services/runtime";
import { ExtensionError, type Dependencies } from "../types";

const sha = z.string().regex(/^[a-f0-9]{64}$/);
const selection = z.strictObject({ digest: sha.nullable(), revision: z.int().nonnegative() });
/** Control plane management and versioned plugin calls use the same identity boundary. */
export function extensionRoutes(deps: Dependencies, runtime: ReturnType<typeof createRuntime>) {
  async function actor(request: Request, manage = false) {
    const user = await deps.identity.actor(request.headers);
    if (!user) throw new ExtensionError(401, "请先登录");
    if (request.method !== "GET" && request.headers.get("origin") !== deps.origin) throw new ExtensionError(403, "来源无效");
    if (manage && !can(user, "extension.manage")) throw new ExtensionError(403, "无扩展管理权限");
    return user;
  }
  const path = "/api/v1/extensions/:id/operations/:operation";
  return new Elysia({ name: "console-extensions" })
    .onBeforeHandle(({ set }) => {
      set.headers["Cache-Control"] = "no-store";
    })
    .onError(({ error, status }) => {
      if (error instanceof ExtensionError) return status(error.status, { error: error.message });
    })
    .get("/api/console-extensions/appearance", () => runtime.appearance())
    .get("/api/console-extensions/catalog", async ({ request }) => runtime.catalog(await actor(request)))
    .get("/api/console-extensions", async ({ request }) => {
      await actor(request, true);
      return { safe: !!deps.safe, storage: !!deps.objectStore, sdkVersion, items: await runtime.repo.list() };
    })
    .post(
      "/api/console-extensions/packages",
      async ({ request, body }) => {
        const user = await actor(request, true);
        const { file, digest, revision } = (body ?? {}) as { file?: File; digest?: string; revision?: string };
        if (!(file instanceof File) || file.size > maxBytes) throw new ExtensionError(422, "需要 4 MiB 以内的 SDK 扩展包");
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (digest === undefined) {
          const { manifest, digest } = inspect(bytes);
          return { manifest, digest };
        }
        if (!sha.safeParse(digest).success || !revision || !/^\d+$/.test(revision))
          throw new ExtensionError(422, "需要确认摘要和安装修订");
        const candidate = await saveArchive(deps.objectStore, bytes, digest);
        return runtime.repo.select(candidate.manifest.key, digest, Number(revision), user.userId, candidate);
      },
      { parse: "formdata" },
    )
    .put("/api/console-extensions/:key/selection", async ({ request, params, body }) => {
      const user = await actor(request, true);
      const result = selection.safeParse(body);
      if (!result.success) throw new ExtensionError(422, "版本选择无效");
      return runtime.repo.select(params.key, result.data.digest, result.data.revision, user.userId);
    })
    .get("/api/v1/extensions/:id/assets/:digest", async ({ request, params }) =>
      runtime.asset(await actor(request), params.id, params.digest),
    )
    .get(path, async ({ request, params }) => runtime.call(await actor(request), request, params.id, params.operation, {}))
    .put(path, async ({ request, params, body }) => runtime.call(await actor(request), request, params.id, params.operation, body));
}
