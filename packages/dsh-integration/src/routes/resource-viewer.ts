import { PublicationError } from "@mothership/publications";
import { dshResourceViewerPath } from "../../contracts";
import type { createResourceViewerService, DshViewerContext } from "../services/resource-viewer";

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const headers = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "sandbox; default-src 'none'",
};
const failures: Record<number, string> = {
  403: "当前工作台身份已失效",
  404: "找不到当前可查看的资源或文件",
  422: "资源查看参数无效",
  503: "资源暂时无法读取，请稍后重试",
};

function failure(status: number) {
  return Response.json({ error: failures[status] }, { status, headers });
}

function validQuery(query: URLSearchParams, names: string[]) {
  return query.size === names.length && names.every(name => query.getAll(name).length === 1);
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
    const item = section === "items" && !!id && uuid.test(id) && extra === undefined && (file === undefined || file === "file");
    if (!catalog && !usage && !account && !item) return failure(404);
    if (request.method !== "GET") return Response.json({ error: "资源查看仅支持 GET 请求" }, { status: 405, headers: { ...headers, Allow: "GET" } });
    const names = !item ? [] : file ? ["versionId", "path"] : ["versionId"];
    if (!validQuery(searchParams, names)) return failure(422);
    const versionId = searchParams.get("versionId");
    const filePath = searchParams.get("path");
    if (item && !uuid.test(versionId ?? "") || file && !filePath) return failure(422);
    try {
      await viewer.authorize(context);
      const response = catalog ? await viewer.catalog(context, startedAt)
        : usage ? await viewer.usage(context.actor)
        : account ? await viewer.account(context)
        : file ? await viewer.preview(context.scope, id!.toLowerCase(), versionId!.toLowerCase(), filePath!)
        : await viewer.detail(context.scope, id!.toLowerCase(), versionId!.toLowerCase());
      return Response.json(response, { headers });
    } catch (error) {
      return failure(error instanceof PublicationError && Object.hasOwn(failures, error.status) ? error.status : 503);
    }
  };
}
