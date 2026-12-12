import { authorTargets } from "../services/author-targets";
import { pluginBrowserPath } from "../../contracts";
import type { createSubmissionPermission, submissionService } from "../services/submissions";
import { requireBrowser, SubmissionError, type PluginBrowserHandler } from "../services/submission-types";
import { uuidPattern, type uploadService } from "../services/uploads";

import { errorResponse } from "./errors";

import { metadata } from "./metadata";
import type { catalogService } from "../services/catalog";
import type { receiptRepository } from "../repositories/receipts";

/** Only invoked after workspace host, browser origin and original session checks in the gateway. */
export function browserRoutes(
  uploads: ReturnType<typeof uploadService>,
  submissions: ReturnType<typeof submissionService>,
  catalog: ReturnType<typeof catalogService>,
  receipts: ReturnType<typeof receiptRepository>,
  maySubmit: ReturnType<typeof createSubmissionPermission>,
  publication?: Parameters<typeof authorTargets>[2],
): PluginBrowserHandler {
  return async (request, ctx) => {
    try {
      const { pathname } = new URL(request.url);
      if (!pathname.startsWith(pluginBrowserPath + "/")) throw new SubmissionError(404, "route-not-found");
      const route = pathname.slice(pluginBrowserPath.length + 1).split("/");
      const [group, id, action] = route;
      if (request.method === "GET" && (group === "catalog" || group === "installed")) {
        let data;
        if (route.length === 1)
          data = group === "installed" ? await receipts.list(ctx.identity) : await catalog.current(ctx.identity);
        else if (group === "catalog" && id && uuidPattern.test(id) && action === "versions") {
          if (route.length === 3) data = await catalog.history(ctx.identity, id.toLowerCase());
          if (route.length === 4 && uuidPattern.test(route[3]!))
            data = await catalog.exact(ctx.identity, id.toLowerCase(), route[3]!.toLowerCase());
        }
        if (data === undefined) throw new SubmissionError(404, "route-not-found");
        await requireBrowser(ctx);
        return Response.json(data, { headers: { "Cache-Control": "no-store" } });
      }
      if (!await maySubmit(ctx.identity)) throw new SubmissionError(403, "submission-denied");
      const { verify, identity } = ctx;
      ctx = { ...ctx, verify: async tx => await verify(tx) && await maySubmit(identity, tx) };
      if (route.length === 1 && group === "author-targets" && request.method === "GET") {
        const data = await authorTargets(await submissions.list(ctx.identity.userId), name => uploads.target(ctx, name), publication);
        await requireBrowser(ctx);
        return Response.json(data, { headers: { "Cache-Control": "no-store" } });
      }
      if (route.length === 1 && group === "submission-target" && request.method === "GET") {
        const target = await uploads.target(ctx, new URL(request.url).searchParams.get("packageName"));
        const current = target.resourceId && publication ? await publication(target.resourceId) : null;
        await requireBrowser(ctx);
        return Response.json({ ...target, current }, { headers: { "Cache-Control": "no-store" } });
      }
      if (route.length === 1 && group === "upload-intents" && request.method === "POST") {
        const body = await metadata(request);
        await requireBrowser(ctx);
        const result = await uploads.intent(ctx, body);
        return Response.json(result, { status: result.token ? 201 : 200 });
      }
      if (route.length === 2 && group === "upload-intents" && id && uuidPattern.test(id) && request.method === "GET")
        return Response.json(await uploads.status(ctx.identity, id));
      if (
        route.length === 3 &&
        group === "upload-intents" &&
        id &&
        uuidPattern.test(id) &&
        action === "abandon" &&
        request.method === "POST"
      ) {
        await requireBrowser(ctx);
        return Response.json(await uploads.abandon(ctx, id));
      }
      if (group === "submissions") {
        if (route.length === 1 && request.method === "GET")
          return Response.json(await submissions.list(ctx.identity.userId));
        if (id && uuidPattern.test(id)) {
          if (route.length === 2 && request.method === "GET")
            return Response.json(await submissions.detail(id, ctx.identity.userId));
          if (route.length === 3 && action === "withdraw" && request.method === "POST") {
            const body = await metadata(request);
            if (
              !body ||
              typeof body !== "object" ||
              !("revision" in body) ||
              typeof body.revision !== "number" ||
              !Number.isSafeInteger(body.revision) ||
              body.revision < 1
            )
              throw new SubmissionError(422, "invalid-revision");
            await requireBrowser(ctx);
            return Response.json(await submissions.withdraw(id, ctx, body.revision));
          }
        }
      }
      throw new SubmissionError(404, "route-not-found");
    } catch (error) {
      return errorResponse(error);
    }
  };
}
