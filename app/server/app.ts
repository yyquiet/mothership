import { openapi } from "@elysiajs/openapi";
import { Elysia, ElysiaCustomStatusResponse, t, type AnyElysia } from "elysia";
import { IdentityError } from "@mothership/identity";
import { apiResult, classify, matchErrorRoute, responseDocumentation, wrapApiResponse } from "@mothership/api/server";
import { version as releaseVersion } from "../../package.json";

/** Creates the HTTP application without opening a socket. */
export function createApp(...plugins: AnyElysia[]) {
  const version = process.env.MOTHERSHIP_VERSION?.trim() || releaseVersion;
  const gitRevision = process.env.MOTHERSHIP_GIT_REVISION?.trim() || null;
  const routes = new WeakMap<Request, { route: string; preparedId?: string }>();
  const app = new Elysia()
    .wrap(handle => async (request: Request) => {
      const started = performance.now();
      const response: unknown = await handle(request);
      if (!(response instanceof Response)) throw new TypeError("Expected an HTTP response");
      const context = routes.get(request);
      const fallback = !context && (response.status === 400 || response.status === 404)
        ? matchErrorRoute(app.routes, request) : undefined;
      if (response.status === 404 && fallback?.allow) {
        const denied = new Response(null, { status: 405, headers: { Allow: fallback.allow } });
        return wrapApiResponse(request, denied, fallback.route, started);
      }
      return wrapApiResponse(request, response, context?.route ?? fallback?.route, started, context?.preparedId);
    })
    .onTransform(({ request, route }) => { routes.set(request, { route }); })
    .onAfterHandle(({ request, responseValue, set, route }) => {
      if (responseValue instanceof Response || responseValue instanceof ElysiaCustomStatusResponse ||
          request.method === "HEAD" || typeof set.status !== "number" || set.status >= 300) return;
      const protocol = classify(route, request.method);
      if (protocol !== "json" && protocol !== "page") return;
      const result = apiResult(request.method, route, responseValue, set.status);
      routes.set(request, { route, preparedId: result.body.requestId });
      set.headers["X-Request-Id"] = result.body.requestId;
      set.status = result.status;
      return result.body;
    })
    .onError(({ error, status, code }) => {
      if (error instanceof IdentityError) return status(error.status, { error: error.message, ...(error.code ? { code: error.code } : {}) });
      if (code === "VALIDATION") return status(422, { error: "请求参数无效" });
      if (code === "PARSE") return status(400, { error: "请求格式错误" });
    })
    .use(openapi({ documentation: { info: { title: "Mothership", version } } }))
    .use(plugins)
    .get("/health", ({ set }) => {
      set.headers["Cache-Control"] = "no-store";
      return { status: "ok" as const, version, gitRevision };
    }, {
      response: t.Object({ status: t.Literal("ok"), version: t.String(), gitRevision: t.Nullable(t.String()) }),
      detail: { summary: "Health probe" },
    });
  for (const route of app.routes) {
    const responses = responseDocumentation(route.method, route.path);
    if (responses) route.hooks.detail = { ...route.hooks.detail, responses };
  }
  return app;
}
