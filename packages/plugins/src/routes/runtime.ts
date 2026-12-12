import { Elysia, t } from "elysia";
import type { uploadService } from "../services/uploads";
import { SubmissionError } from "../services/submission-types";
import { errorResponse } from "./errors";

/** The raw Host stream is only accepted under a dedicated, single-purpose upload credential. */
export function uploadRoutes(uploads: ReturnType<typeof uploadService>) {
  return new Elysia({ name: "plugins.uploads" }).put(
    "/api/v1/runtime/plugins/uploads/:id",
    async ({ request, params }) => {
      try {
        const token = /^PluginUpload ([A-Za-z0-9_-]{43})$/.exec(request.headers.get("authorization") ?? "")?.[1];
        if (!token) throw new SubmissionError(401, "upload-token-invalid");
        if (request.headers.has("origin") || request.headers.get("sec-fetch-site") === "cross-site")
          throw new SubmissionError(403, "host-upload-required");
        const result = await uploads.accept(params.id, token, request);
        return Response.json(result, { headers: { "Cache-Control": "no-store" } });
      } catch (error) {
        return errorResponse(error);
      }
    },
    { parse: "none", params: t.Object({ id: t.String({ format: "uuid" }) }) },
  );
}
