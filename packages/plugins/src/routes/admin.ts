import { Elysia, t } from "elysia";
import type { submissionService } from "../services/submissions";
import { SubmissionError } from "../services/submission-types";
import { errorResponse } from "./errors";

export type PluginActorLookup = (headers: Headers) => Promise<{ userId: string; platformAdmin: boolean } | null>;

/** Administrative reads require an active platform administrator on every request. */
export function adminSubmissionRoutes(service: ReturnType<typeof submissionService>, actor: PluginActorLookup) {
  async function read(request: Request, id?: string) {
    try {
      const user = await actor(request.headers);
      if (!user) throw new SubmissionError(401, "sign-in-required");
      if (!user.platformAdmin) throw new SubmissionError(403, "admin-required");
      const result = id ? await service.detail(id) : await service.list();
      return Response.json(result, { headers: { "Cache-Control": "no-store" } });
    } catch (error) {
      return errorResponse(error);
    }
  }
  return new Elysia({ name: "plugins.submissions.admin" })
    .get("/api/plugins/submissions", ({ request }) => read(request))
    .get("/api/plugins/submissions/:id", ({ request, params }) => read(request, params.id), {
      params: t.Object({ id: t.String({ format: "uuid" }) }),
    });
}
