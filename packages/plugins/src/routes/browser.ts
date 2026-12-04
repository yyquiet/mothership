import { pluginBrowserPath } from "../../contracts";
import type { submissionService } from "../services/submissions";
import { requireBrowser, SubmissionError, type PluginBrowserHandler } from "../services/submission-types";
import { uuidPattern, type uploadService } from "../services/uploads";

import { errorResponse } from "./errors";

/** Bound metadata separately from the larger, streaming Host upload. */
async function metadata(request: Request) {
  if (request.headers.get("content-type")?.split(";")[0]?.trim() !== "application/json")
    throw new SubmissionError(415, "json-required");
  const reader = request.body?.getReader();
  if (!reader) throw new SubmissionError(400, "json-required");
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > 32 * 1024) {
        await reader.cancel();
        throw new SubmissionError(413, "metadata-too-large");
      }
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks, length).toString("utf8")) as unknown;
  } catch (error) {
    if (error instanceof SubmissionError) throw error;
    throw new SubmissionError(400, "invalid-json");
  } finally {
    reader.releaseLock();
  }
}

/** Only invoked after workspace host, browser origin and original session checks in the gateway. */
export function browserRoutes(
  uploads: ReturnType<typeof uploadService>,
  submissions: ReturnType<typeof submissionService>,
): PluginBrowserHandler {
  return async (request, ctx) => {
    try {
      const { pathname } = new URL(request.url);
      if (!pathname.startsWith(pluginBrowserPath + "/")) throw new SubmissionError(404, "route-not-found");
      const route = pathname.slice(pluginBrowserPath.length + 1).split("/");
      const [group, id, action] = route;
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
