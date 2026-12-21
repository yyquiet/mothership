import { Elysia, t } from "elysia";
import { requestIdFor } from "@mothership/api/server";
import { appExportBrowserPath, type PluginWorkspaceIdentity } from "../../contracts";
import type { AppExportService } from "../services/app-exports";
import {
  sha256Pattern,
  type AppExportContext,
  type AppExportScope,
  type ExportRequest,
} from "../services/export-input";
import type { ArchiveLimits } from "../services/inspection-types";
import { SubmissionError, type PluginBrowserHandler } from "../services/submission-types";
import { uuidPattern } from "../services/uploads";
import { errorResponse } from "./errors";
import { metadata } from "./metadata";
import type { ResolvePluginRuntime } from "./runtime-catalog";

type Target = { organizationId: string; workspaceId: string; source: "cloud" | "local" };
interface Dependencies {
  service: AppExportService | null;
  resolveRuntime: ResolvePluginRuntime;
  limits: ArchiveLimits;
  brand(): Promise<{ brand: unknown; brandFallback: boolean }>;
  browserScope(
    identity: PluginWorkspaceIdentity,
    kind: AppExportScope["workspaceKind"],
  ): Promise<AppExportScope | null>;
  consoleContext(request: Request, target: Target): Promise<AppExportContext | null>;
}
const prefix = "/api/v1/runtime/app-exports";
const id = t.String({ format: "uuid" });
const raw = { parse: "none" as const, params: t.Object({ id }) };
const owner = { organizationId: id, workspaceId: id, source: t.Union([t.Literal("cloud"), t.Literal("local")]) };
const historyQuery = t.Object({ ...owner, offset: t.Optional(t.String()) });
function historyOffset(request: Request) {
  const offsets = new URL(request.url).searchParams.getAll("offset");
  if (offsets.length > 1 || !/^(0|[1-9]\d{0,8})$/.test(offsets[0] ?? "0"))
    throw new SubmissionError(422, "validation-failed");
  return Number(offsets[0] ?? 0);
}
const json = (value: unknown, status = 200) =>
  Response.json(value, { status, headers: { "Cache-Control": "no-store" } });

/** 只有经应用装配确认的工作台和本人控制台会话能访问同一份制品。 */
export function exportRoutes(deps: Dependencies) {
  const jobs = () => {
    if (!deps.service) throw new SubmissionError(503, "unavailable");
    return deps.service;
  };
  async function guarded(run: () => Promise<Response>) {
    try {
      return await run();
    } catch (error) {
      return errorResponse(error instanceof SubmissionError ? error : new SubmissionError(503, "unavailable"));
    }
  }

  async function download(ctx: AppExportContext, id: string) {
    const { body, size, filename } = await jobs().download(ctx, id);
    const safe = /^[a-zA-Z0-9][a-zA-Z0-9._-]*\.tar\.gz$/.test(filename) ? filename : id + ".tar.gz";
    return new Response(body, {
      headers: {
        "Content-Disposition": 'attachment; filename="' + safe + '"',
        "Content-Length": String(size),
        "Content-Type": "application/gzip",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }

  const browser: PluginBrowserHandler = (request, binding) =>
    guarded(async () => {
      const scope = binding.workspaceKind && (await deps.browserScope(binding.identity, binding.workspaceKind));
      if (!scope || !(await binding.verify())) throw new SubmissionError(403, "permission-denied");
      const ctx: AppExportContext = {
        ...binding,
        identity: { ...scope, instanceId: binding.identity.instanceId },
        requestId: requestIdFor(request),
      };
      const path = new URL(request.url).pathname;
      const method = request.method;
      if (path === appExportBrowserPath) {
        if (method === "GET")
          return json({ ...(await jobs().list(ctx, 20, historyOffset(request))), ...(await deps.brand()) });
        if (method === "POST") {
          const result = await jobs().create(ctx, (await metadata(request, 96 * 1024)) as ExportRequest);
          return json(result, result.job.status === "ready" ? 200 : 202);
        }
      }
      const [jobId, action, ...rest] = path.slice(appExportBrowserPath.length + 1).split("/");
      if (path.startsWith(appExportBrowserPath + "/") && jobId && uuidPattern.test(jobId) && !rest.length) {
        if (method === "GET" && action === undefined) return json(await jobs().get(ctx, jobId));
        if (method === "GET" && action === "download") return download(ctx, jobId);
        if (method === "POST" && action === "cancel") return json(await jobs().cancel(ctx, jobId));
      }
      throw new SubmissionError(404, "route-not-found");
    });

  async function runtime(request: Request, needsToken = true) {
    if (request.headers.has("origin") || request.headers.get("sec-fetch-site") === "cross-site")
      throw new SubmissionError(403, "host-upload-required");
    const identity = await deps.resolveRuntime(request);
    if (!identity) throw new SubmissionError(401, "invalid-runtime-credential");
    if (identity === "denied" || "denied" in identity) throw new SubmissionError(403, "PLUGIN_WORKSPACE_DENIED");
    const token = request.headers.get("x-mothership-export-token") ?? "";
    if (needsToken && !sha256Pattern.test(token)) throw new SubmissionError(401, "upload-token-invalid");
    return { identity, token, requestId: requestIdFor(request) };
  }
  async function fromConsole(request: Request, target: Target, jobId?: string) {
    // Identity errors, including account switches, keep the application's normal HTTP mapping.
    const ctx = await deps.consoleContext(request, target);
    if (!ctx) return json({ code: "UNAUTHENTICATED" }, 401);
    return guarded(async () =>
      jobId ? download(ctx, jobId) : json(await jobs().list(ctx, 20, historyOffset(request))),
    );
  }
  const plugin = new Elysia({ name: "plugins.app-exports" })
    .get("/api/app-exports", ({ request, query }) => fromConsole(request, query), { query: historyQuery })
    .get("/api/app-exports/:id/download", ({ request, query, params }) => fromConsole(request, query, params.id), {
      query: t.Object(owner),
      params: raw.params,
    })
    .get(prefix + "/brand", ({ request }) =>
      guarded(async () => {
        await runtime(request, false);
        return json(await deps.brand());
      }),
    )
    .get(prefix + "/limits", ({ request }) =>
      guarded(async () => {
        await runtime(request, false);
        return json(deps.limits);
      }),
    )
    .post(
      prefix + "/claims",
      ({ request }) =>
        guarded(async () => {
          const host = await runtime(request, false);
          const body = await metadata(request, 1024);
          if (
            !body ||
            typeof body !== "object" ||
            Object.keys(body).length !== 1 ||
            !("previewId" in body) ||
            typeof body.previewId !== "string" ||
            !uuidPattern.test(body.previewId)
          )
            throw new SubmissionError(422, "invalid-runtime-input");
          return json(await jobs().claim(host, body.previewId));
        }),
      { parse: "none" },
    )
    .post(
      prefix + "/:id/uploads",
      ({ request, params }) =>
        guarded(async () => {
          const ctx = await runtime(request);
          const body = await metadata(request);
          if (
            !body ||
            typeof body !== "object" ||
            !("size" in body) ||
            !("sha256" in body) ||
            typeof body.size !== "number" ||
            !Number.isSafeInteger(body.size) ||
            body.size < 1 ||
            typeof body.sha256 !== "string" ||
            !sha256Pattern.test(body.sha256)
          )
            throw new SubmissionError(422, "invalid-runtime-input");
          return json(await jobs().uploads(ctx, params.id, { size: body.size, sha256: body.sha256 }));
        }),
      raw,
    )
    .put(
      prefix + "/:id/uploads/:part",
      ({ request, params, server }) =>
        guarded(async () => {
          const ctx = await runtime(request);
          const size = Number(request.headers.get("content-length"));
          const sha256 = request.headers.get("x-mothership-part-sha256") ?? "";
          if (
            request.headers.get("content-type") !== "application/octet-stream" ||
            !request.body ||
            !Number.isSafeInteger(size) ||
            size <= 0 ||
            !sha256Pattern.test(sha256)
          )
            throw new SubmissionError(422, "invalid-runtime-input");
          // RustFS may still be consuming the final bytes after the client finishes writing.
          server?.timeout(request, 180);
          return json(
            await jobs().uploadPart(ctx, params.id, Number(params.part), { size, sha256, body: request.body }),
          );
        }),
      { parse: "none", params: t.Object({ id, part: t.String({ pattern: "^[1-9][0-9]{0,3}$" }) }) },
    )
    .post(
      prefix + "/:id/complete",
      ({ request, params, server }) =>
        guarded(async () => {
          const ctx = await runtime(request);
          // Assembly and verification are bounded by the persisted task deadline.
          server?.timeout(request, 0);
          return json(await jobs().complete(ctx, params.id));
        }),
      raw,
    )
    .post(
      prefix + "/:id/fail",
      ({ request, params }) =>
        guarded(async () => {
          const ctx = await runtime(request);
          const body = await metadata(request);
          const code =
            body && typeof body === "object" && "code" in body && typeof body.code === "string" ? body.code : undefined;
          return json(await jobs().fail(ctx, params.id, code));
        }),
      raw,
    );
  return { browser, plugin };
}
