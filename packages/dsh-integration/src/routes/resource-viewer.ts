import { requestIdFor } from "@mothership/api/server";
import { PublicationError } from "@mothership/publications";
import { dshExtensionResourcesHeader, dshResourceViewerPath } from "../../contracts";
import type { createResourceViewerService, DshViewerContext } from "../services/resource-viewer";

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const headers = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "sandbox; default-src 'none'",
};
const failures: Record<number, string> = {
  400: "请求格式错误",
  413: "请求内容过大",
  415: "请使用 JSON 格式",
  403: "当前工作台身份已失效",
  404: "找不到当前可查看的资源或文件",
  409: "资源偏好已变化，请刷新后重试",
  422: "资源查看参数无效",
  503: "资源暂时无法读取，请稍后重试",
};

function failure(status: number) {
  return Response.json({ error: failures[status] }, { status, headers });
}

function validQuery(query: URLSearchParams, names: string[]) {
  return query.size === names.length && names.every(name => query.getAll(name).length === 1);
}

/** Bound browser JSON before invoking handlers or writing a preference. */
async function readObject(request: Request, maxBytes: number) {
  if (request.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() !== "application/json") return failure(415);
  const reader = request.body?.getReader();
  if (!reader) return failure(400);
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) { await reader.cancel(); return failure(413); }
      chunks.push(value);
    }
    const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    return value as Record<string, unknown>;
  } catch { return failure(400); }
  finally { reader.releaseLock(); }
}

/** Dispatches the reserved browser routes after workbench authentication. */
export function createResourceViewerRoutes(viewer: ReturnType<typeof createResourceViewerService>) {
  return async (request: Request, context: DshViewerContext): Promise<Response> => {
    const startedAt = Date.now();
    const { pathname, searchParams } = new URL(request.url);
    if (!pathname.startsWith(dshResourceViewerPath + "/")) return failure(404);
    const path = pathname.slice(dshResourceViewerPath.length);
    const [section, id, file, extra] = path.slice(1).split("/");
    const catalog = path === "/catalog";
    const usage = path === "/usage";
    const account = path === "/account";
    const supportsExtensions = request.headers.get(dshExtensionResourcesHeader) === "1";
    const run = supportsExtensions && section === "items" && !!id && uuid.test(id) && file === "run" && extra === undefined;
    const preference = section === "items" && !!id && uuid.test(id) && file === "preference" && extra === undefined;
    const item = section === "items" && !!id && uuid.test(id) && extra === undefined && (file === undefined || file === "file");
    if (!catalog && !usage && !account && !item && !preference && !run) return failure(404);
    const method = run ? "POST" : preference ? "PATCH" : "GET";
    if (request.method !== method) return Response.json({ error: "资源请求方法无效" }, { status: 405, headers: { ...headers, Allow: method } });
    const names = run ? ["versionId"] : !item ? [] : file ? ["versionId", "path"] : ["versionId"];
    if (!validQuery(searchParams, names)) return failure(422);
    const versionId = searchParams.get("versionId");
    const filePath = searchParams.get("path");
    if ((item || run) && (!uuid.test(versionId ?? "") || file === "file" && !filePath)) return failure(422);
    try {
      if (preference || run) {
        const body = await readObject(request, run ? 128 * 1024 : 256);
        if (body instanceof Response) return body;
        if (!body || request.signal.aborted) return failure(422);
        await viewer.authorize(context);
        if (run) {
          if (Object.keys(body).length !== 1 || !Object.hasOwn(body, "input")) return failure(422);
          const result = await viewer.run(context.scope, id!.toLowerCase(), versionId!.toLowerCase(), body.input, request.signal, requestIdFor(request));
          return Response.json(result, { headers });
        }
        if (Object.keys(body).length !== 2 || typeof body.enabled !== "boolean" || typeof body.revision !== "number" ||
          !Number.isSafeInteger(body.revision) || body.revision < 0) return failure(422);
        return Response.json(await viewer.setPreference(context, id!.toLowerCase(), body.enabled, body.revision, supportsExtensions), { headers });
      }
      await viewer.authorize(context);
      const response = catalog ? await viewer.catalog(context, startedAt, supportsExtensions)
        : usage ? await viewer.usage(context.actor)
        : account ? await viewer.account(context)
        : file ? await viewer.preview(context.scope, id!.toLowerCase(), versionId!.toLowerCase(), filePath!)
        : await viewer.detail(context, id!.toLowerCase(), versionId!.toLowerCase(), supportsExtensions);
      return Response.json(response, { headers });
    } catch (error) {
      return failure(error instanceof PublicationError && Object.hasOwn(failures, error.status) ? error.status : 503);
    }
  };
}
