import { Elysia } from "elysia";
import { z } from "zod";
import { can } from "@mothership/authorization";
import { maxBytes } from "@mothership/console-sdk";
import { inspectArchive } from "../services/archive";
import { events } from "../repositories/events";
import type { createRuntime } from "../services/runtime";
import { ExtensionError, type Dependencies, type ExtensionActor } from "../types";

const sha = z.string().regex(/^[a-f0-9]{64}$/);
const revisionSchema = z.int().nonnegative();
const organization = z.uuid();
const configScope = z.enum(["platform", "organization", "user"]);
const patch = z.strictObject({ revision: revisionSchema, values: z.record(z.string(), z.unknown()) });
const selection = z.strictObject({
  digest: sha.nullable(), revision: revisionSchema, configRevision: revisionSchema.optional(),
  themeRevision: revisionSchema.optional(), themeSelections: z.int().nonnegative().optional(),
});
const auditFilter = z.strictObject({ actor: z.string().max(256).optional(), action: z.string().max(64).optional(),
  feature: z.string().max(64).optional(), page: z.coerce.number().int().min(1).max(100000).default(1) });

/** Control plane management and versioned plugin calls use the same identity boundary. */
export function extensionRoutes(deps: Dependencies, runtime: ReturnType<typeof createRuntime>) {
  async function actor(request: Request, manage = false) {
    const user = await deps.identity.actor(request.headers);
    if (!user) throw new ExtensionError(401, "请先登录", "UNAUTHENTICATED");
    if (request.method !== "GET" && request.headers.get("origin") !== deps.origin) throw new ExtensionError(403, "Invalid request origin", "INVALID_ORIGIN");
    if (manage && !can(user, "extension.manage")) throw new ExtensionError(403, "无扩展管理权限", "PERMISSION_DENIED");
    return user;
  }
  async function principal(request: Request): Promise<ExtensionActor> {
    const user = await actor(request);
    const ids = new URL(request.url).searchParams.getAll("organizationId");
    if (!ids.length) return user;
    if (ids.length !== 1 || !organization.safeParse(ids[0]).success) throw new ExtensionError(422, "组织标识无效", "EXTENSION_ORGANIZATION_INVALID");
    if (!runtime.hasOrganizationEntries()) return user;
    const member = await deps.identity.membership(ids[0], user.userId);
    return member ? { ...user, member } : user;
  }
  const { manage } = runtime;
  const path = "/api/v1/extensions/:id/operations/:operation";
  const file = "/api/v1/extensions/:id/files/:ticket";
  const configPath = "/api/v1/extensions/:id/configurations/:scope";
  async function configuration(request: Request, id: string, scope: string) {
    const user = await principal(request);
    const params = new URL(request.url).searchParams;
    if ([...params.keys()].some(key => key !== "organizationId" || scope !== "organization"))
      throw new ExtensionError(422, "配置目标无效", "EXTENSION_CONFIG_INVALID", { location: "scope" });
    const target = configScope.safeParse(scope);
    if (!target.success) throw new ExtensionError(422, "配置范围无效", "EXTENSION_CONFIG_INVALID", { location: "scope" });
    return runtime.configurationFor(user, request, id, target.data);
  }
  return new Elysia({ name: "console-extensions" })
    .onBeforeHandle(({ set }) => {
      set.headers["Cache-Control"] = "no-store";
    })
    .onError(({ error, status }) => {
      if (error instanceof ExtensionError) return status(error.status, { error: error.message, code: error.code, ...(error.params && { params: error.params }) });
    })
    .get("/api/console-extensions/appearance", () => runtime.appearance())
    .get("/api/console-extensions/theme/login", () => runtime.themes.login())
    .get("/api/console-extensions/theme", async ({ request }) => {
      const user = await actor(request);
      const digests = new URL(request.url).searchParams.getAll("digest");
      if (digests.length > 1 || (digests.length && !sha.safeParse(digests[0]).success))
        throw new ExtensionError(422, "Invalid theme digest.", "EXTENSION_THEME_SELECTION_INVALID");
      return runtime.themes.member(user.userId, digests[0]);
    })
    .put("/api/console-extensions/theme", async ({ request, body }) => {
      const user = await actor(request);
      return manage.write(() => runtime.themes.select(user.userId, body));
    })
    .get("/api/console-extensions/theme/policy", async ({ request }) => {
      await actor(request, true);
      return runtime.themes.policy();
    })
    .put("/api/console-extensions/theme/policy", async ({ request, body }) => {
      const user = await actor(request, true);
      return manage.write(() => runtime.themes.configure(user.userId, body));
    })
    .get("/api/console-extensions/catalog", async ({ request }) => runtime.catalog(await principal(request)))
    .get("/api/console-extensions/directory-status", async ({ request }) => {
      await actor(request, true);
      return { hasDirectory: await runtime.hasDirectory() };
    })
    .get("/api/console-extensions", async ({ request }) => {
      return runtime.summary(await actor(request, true));
    })
    .get("/api/console-extensions/:id/themes/:digest", async ({ request, params }) => {
      await actor(request, true);
      if (!z.uuid().safeParse(params.id).success || !sha.safeParse(params.digest).success)
        throw new ExtensionError(422, "版本选择无效", "EXTENSION_SELECTION_INVALID");
      return runtime.repo.themePreview(params.id, params.digest);
    })
    .get("/api/console-extensions/:id/theme-impact", async ({ request, params }) => {
      await actor(request, true);
      if (!z.uuid().safeParse(params.id).success)
        throw new ExtensionError(422, "Invalid theme installation.", "EXTENSION_SELECTION_INVALID");
      return manage.themeImpact(params.id);
    })
    .get("/api/console-extensions/:id/events", async ({ request, params, query }) => {
      const user = await actor(request, true);
      const filter = auditFilter.safeParse(query);
      if (!z.uuid().safeParse(params.id).success || !filter.success)
        throw new ExtensionError(422, "Invalid audit filter.", "EXTENSION_AUDIT_FILTER_INVALID");
      const result = await events(deps.db, params.id, filter.data);
      for (const { details } of result.items) if (details) {
        if (!can(user, "budget.read")) { delete details.budget; delete details.previous; delete details.paused; }
        if (!can(user, "model.read")) delete details.modelId;
      }
      return result;
    })
    .get("/api/console-extensions/service-bindings", async ({ request }) => {
      await actor(request, true);
      return runtime.serviceBindings();
    })
    .put("/api/console-extensions/service-bindings", async ({ request, body }) => {
      const user = await actor(request, true);
      return manage.write(() => runtime.configureBinding(body, user.userId));
    })
    .post("/api/console-extensions/restart", async ({ request, body }) => manage.restart(await actor(request, true), body))
    .post("/api/console-extensions/:id/worker-retries", async ({ request, params, body }) => {
      const user = await actor(request, true);
      if (!can(user, "extension.restart")) throw new ExtensionError(403, "没有重启权限", "PERMISSION_DENIED");
      const retry = z.strictObject({ generation: z.uuid() }).safeParse(body);
      if (!retry.success || !z.uuid().safeParse(params.id).success) throw new ExtensionError(422, "无效的重试请求", "EXTENSION_WORKER_RETRY_INVALID");
      return manage.write(() => runtime.retryWorker(params.id, retry.data.generation, user.userId));
    })
    .post("/api/console-extensions/:id/cleanup-retries", async ({ request, params, body }) => {
      const user = await actor(request, true);
      if (!can(user, "extension.restart")) throw new ExtensionError(403, "Restart permission required.", "PERMISSION_DENIED");
      const retry = z.strictObject({ revision: revisionSchema }).safeParse(body);
      if (!retry.success || !z.uuid().safeParse(params.id).success)
        throw new ExtensionError(422, "Invalid cleanup retry request.", "EXTENSION_CLEANUP_RETRY_INVALID");
      return manage.write(() => runtime.retryCleanup(params.id, retry.data.revision, user.userId));
    })
    .post("/api/console-extensions/:id/uninstall", async ({ request, params, body }) => {
      const user = await actor(request, true);
      if (!can(user, "extension.uninstall")) throw new ExtensionError(403, "没有卸载权限", "PERMISSION_DENIED");
      const result = z.strictObject({ revision: revisionSchema }).safeParse(body);
      if (!result.success || !z.uuid().safeParse(params.id).success) throw new ExtensionError(422, "无效的卸载请求", "EXTENSION_UNINSTALL_INVALID");
      return manage.write(async () => {
        await manage.checkImpact(user, params.id);
        return runtime.repo.uninstall(params.id, result.data.revision, user.userId);
      });
    })
    .post(
      "/api/console-extensions/packages",
      async ({ request, body }) => {
        const user = await actor(request, true);
        const { file, digest, revision, configRevision } = (body ?? {}) as {
          file?: File;
          digest?: string;
          revision?: string;
          configRevision?: string;
        };
        if (!(file instanceof File) || file.size > maxBytes)
          throw new ExtensionError(422, `需要 ${maxBytes / 1024 / 1024} MiB 以内的 SDK 扩展包`, "EXTENSION_PACKAGE_SIZE_LIMIT", { maxBytes });
        const bytes = new Uint8Array(await file.arrayBuffer());
        const archive = await inspectArchive(bytes);
        const candidate = { manifest: archive.manifest, digest: archive.digest, contracts: archive.contracts };
        if (digest === undefined) return { ...candidate, ...(await runtime.repo.preview(candidate)) };
        if (configRevision !== undefined && !/^\d+$/.test(configRevision)) throw new ExtensionError(422, "无效的配置修订", "EXTENSION_CONFIG_REVISION_INVALID");
        if (!sha.safeParse(digest).success || !revision || !/^\d+$/.test(revision))
          throw new ExtensionError(422, "需要确认摘要和安装修订", "EXTENSION_CONFIRMATION_REQUIRED");
        return manage.write(async () => {
          const old = (await runtime.repo.all()).find((row) => row.key === candidate.manifest.key);
          if (old?.running && old.running !== digest) await manage.checkImpact(user, old.id);
          return runtime.select(
            candidate.manifest.key,
            digest,
            Number(revision),
            user.userId,
            { ...candidate, bytes },
            configRevision === undefined ? undefined : Number(configRevision),
          );
        });
      },
      { parse: "formdata" },
    )
    .put("/api/console-extensions/:key/selection", async ({ request, params, body }) => {
      const user = await actor(request, true);
      const result = selection.safeParse(body);
      if (!result.success) throw new ExtensionError(422, "版本选择无效", "EXTENSION_SELECTION_INVALID");
      return manage.write(async () => {
        const current = (await runtime.repo.all()).find((entry) => entry.key === params.key);
        if (current && current.running !== result.data.digest) await manage.checkImpact(user, current.id);
        if (result.data.digest === null) {
          if (!current) throw new ExtensionError(404, "未安装此扩展", "EXTENSION_NOT_INSTALLED");
          const { revision, configRevision, themeRevision, themeSelections } = result.data;
          const confirmed = themeRevision !== undefined && themeSelections !== undefined
            ? { revision: themeRevision, selections: themeSelections } : undefined;
          return runtime.disable(current, revision, user.userId, configRevision, confirmed);
        }
        return runtime.select(
          params.key,
          result.data.digest,
          result.data.revision,
          user.userId,
          undefined,
          result.data.configRevision,
        );
      });
    })
    .get(configPath, async ({ request, params }) => (await configuration(request, params.id, params.scope)).form())
    .put(configPath, async ({ request, params, body }) => manage.write(async () => {
      const fields = await configuration(request, params.id, params.scope);
      const data = patch.safeParse(body);
      if (!data.success) throw new ExtensionError(422, "配置格式无效", "EXTENSION_CONFIG_INVALID", { location: "config" });
      return { revision: await fields.update(data.data.revision, data.data.values) };
    }))
    .get("/api/v1/extensions/:id/assets/:digest", async ({ request, params }) =>
      runtime.asset(await principal(request), params.id, params.digest),
    )
    .get(file, ({ request, params }) => runtime.transfer(() => principal(request), request, params.id, params.ticket))
    .put(file, ({ request, params }) => manage.write(() => runtime.transfer(() => principal(request), request, params.id, params.ticket)),
      { parse: "none" })
    .get(path, async ({ request, params }) => runtime.call(() => principal(request), request, params.id, params.operation, {}))
    .post(path, async ({ request, params, body }) =>
      manage.write(async () => runtime.call(() => principal(request), request, params.id, params.operation, body)),
    )
    .post(`${path}/stream`, async ({ request, params, body }) =>
      runtime.call(() => principal(request), request, params.id, params.operation, body, true),
    )
    .put(path, async ({ request, params, body }) =>
      manage.write(async () => runtime.call(() => principal(request), request, params.id, params.operation, body)),
    );
}
