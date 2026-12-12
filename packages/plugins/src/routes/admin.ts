import { can } from "@mothership/authorization";
import { Elysia, getSchemaValidator, t, type TSchema } from "elysia";
import { PublicationError, type SystemPublicationDependencies } from "@mothership/publications";
import type { reviewService } from "../services/review";
import type { submissionService } from "../services/submissions";
import { SubmissionError } from "../services/submission-types";
import type { artifactService } from "../services/artifacts";
import type { publicationStore } from "../services/publication-store";
import { metadata } from "./metadata";
import { errorResponse } from "./errors";

const uuid = t.String({ format: "uuid" });
const params = t.Object({ id: uuid });
const revision = t.Number({ multipleOf: 1, minimum: 1, maximum: Number.MAX_SAFE_INTEGER });

/** Validate the raw parsed JSON before Elysia can strip extra fields or coerce numeric strings. */
function reviewBody<Schema extends TSchema>(body: Schema) {
  const validator = getSchemaValidator(body);
  return {
    params,
    body,
    parse: "none" as const,
    async transform(context: { request: Request; body: unknown }) {
      const raw = await metadata(context.request);
      if (!validator.Check(raw)) throw new SubmissionError(422, "invalid-review-input");
      context.body = raw;
    },
  };
}

const fileQuery = t.Object({ path: t.String({ minLength: 1, maxLength: 4096 }), download: t.Optional(t.Literal("1")) });

const approval = reviewBody(
  t.Object(
    {
      submissionId: uuid,
      submissionRevision: revision,
      resourceRevision: t.Union([revision, t.Null()]),
      artifactSha256: t.String({ pattern: "^[a-f0-9]{64}$" }),
      operationId: uuid,
    },
    { additionalProperties: false },
  ),
);
const rejection = reviewBody(
  t.Object({ submissionRevision: revision, reason: t.String(), operationId: uuid }, { additionalProperties: false }),
);

/** Administrative reads and review decisions require the signed-in platform administrator. */
export function adminSubmissionRoutes(
  service: ReturnType<typeof submissionService>,
  review: ReturnType<typeof reviewService>,
  lookup: SystemPublicationDependencies["identity"]["actor"],
  artifacts: ReturnType<typeof artifactService>,
  store: ReturnType<typeof publicationStore>,
  recent: (id: string) => Promise<import("../../contracts").PluginReceiptReply[]>,
) {
  async function admin(request: Request) {
    const user = await lookup(request.headers);
    if (!user) throw new SubmissionError(401, "sign-in-required");
    if (!can(user, "plugin.read")) throw new SubmissionError(403, "admin-required");
    return user;
  }
  const path = "/api/plugins/submissions";
  return new Elysia({ name: "plugins.submissions.admin" })
    .onError(({ error, code }) => {
      if (code === "PARSE") return errorResponse(new SubmissionError(400, "invalid-json"));
      if (code === "VALIDATION") return errorResponse(new SubmissionError(422, "invalid-review-input"));
      if (error instanceof PublicationError)
        return errorResponse(new SubmissionError(error.status, "publication-conflict"));
      return errorResponse(error);
    })
    .onAfterHandle(({ set }) => {
      set.headers["cache-control"] = "no-store";
    })
    .get(
      "/api/plugins/:id/receipts",
      async ({ request, params }) => {
        const actor = await admin(request);
        if (!(await store.get(actor, params.id))) throw new SubmissionError(404, "resource-unavailable");
        const rows = await recent(params.id);
        await admin(request);
        return rows;
      },
      { params },
    )
    .get(path, async ({ request }) => {
      await admin(request);
      return service.list();
    })
    .get(
      path + "/:id",
      async ({ request, params }) => {
        const actor = await admin(request);
        return review.preview(actor, await service.detail(params.id));
      },
      { params },
    )
    .get(
      path + "/:id/file",
      async ({ request, params, query }) => {
        await admin(request);
        const submission = await service.detail(params.id);
        const file = await artifacts.file(submission.definition, query.path, request.signal, query.download === "1");
        await admin(request);
        return file;
      },
      { params, query: fileQuery },
    )
    .get(
      "/api/plugins/:id/versions/:versionId/file",
      async ({ request, params, query }) => {
        const entry = await store.get(await admin(request), params.id);
        const version = entry?.versions.find((v) => v.id === params.versionId.toLowerCase());
        if (!version) throw new SubmissionError(404, "version-unavailable");
        const file = await artifacts.file(version.definition, query.path, request.signal, query.download === "1");
        await admin(request);
        return file;
      },
      { params: t.Object({ id: uuid, versionId: uuid }), query: fileQuery },
    )
    .get(
      "/api/plugins/:id/versions/:versionId/source-code",
      async ({ request, params }) => {
        const entry = await store.get(await admin(request), params.id);
        if (!entry?.versions.some(version => version.id === params.versionId.toLowerCase()))
          throw new SubmissionError(404, "version-unavailable");
        const result = await service.sourceCode(params.id.toLowerCase(), params.versionId.toLowerCase());
        await admin(request);
        return result;
      },
      { params: t.Object({ id: uuid, versionId: uuid }) },
    )
    .post(
      path + "/:id/approve",
      async ({ request, params, body }) => {
        const actor = await admin(request);
        if (body.submissionId.toLowerCase() !== params.id.toLowerCase())
          throw new SubmissionError(422, "submission-id-mismatch");
        return review.approve(actor, { ...body, submissionId: params.id.toLowerCase() });
      },
      approval,
    )
    .post(
      path + "/:id/reject",
      async ({ request, params, body }) => review.reject(await admin(request), params.id.toLowerCase(), body),
      rejection,
    );
}
