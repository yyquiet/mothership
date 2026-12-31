import { Elysia, t, getSchemaValidator, type Static, type TSchema } from "elysia";
import { uuid, type SystemPublicationDependencies } from "@mothership/publications";
import { pluginPolicyLimits, type PluginWorkspaceDenial, type PluginWorkspaceIdentity } from "../../contracts";
import type { receiptRepository } from "../repositories/receipts";
import type { artifactService } from "../services/artifacts";
import type { catalogService } from "../services/catalog";
import { pluginPolicy } from "../services/policy";
import { SubmissionError } from "../services/submission-types";
import { metadata } from "./metadata";
import { errorResponse } from "./errors";

const strict = { additionalProperties: false } as const;
const generation = t.Number({ multipleOf: 1, minimum: 0, maximum: pluginPolicyLimits.maxGeneration });
const policy = t.Object(
  {
    format: t.Literal(1),
    generation,
    requestDigest: t.String({ pattern: "^[a-f0-9]{64}$" }),
    items: t.Array(t.Object({ resourceId: uuid, versionId: uuid }, strict), { maxItems: pluginPolicyLimits.maxItems }),
  },
  strict,
);
const receipt = t.Object(
  {
    resourceId: uuid,
    versionId: t.Nullable(uuid),
    userEnabled: t.Boolean(),
    policy: t.Union([t.Literal("unknown"), t.Literal("allowed"), t.Literal("denied")]),
    observed: t.Union([
      t.Literal("unknown"),
      t.Literal("missing"),
      t.Literal("disabled"),
      t.Literal("running"),
      t.Literal("restart-required"),
      t.Literal("failed"),
    ]),
    generation,
    operationId: t.Nullable(uuid),
  },
  strict,
);
function read<Schema extends TSchema>(schema: Schema) {
  const validator = getSchemaValidator(schema);
  return async (request: Request): Promise<Static<Schema>> => {
    const raw = await metadata(request);
    if (!validator.Check(raw)) throw new SubmissionError(422, "invalid-runtime-input");
    return raw as Static<Schema>;
  };
}
const readPolicy = read(policy),
  readReceipt = read(receipt);
const versionParams = t.Object({ id: uuid, versionId: uuid });
type RuntimeBinding = NonNullable<PluginWorkspaceDenial["binding"]>;
/** Exposes only the current target of a signed denied credential through the context route. */
class BoundDenial extends SubmissionError {
  constructor(readonly binding: RuntimeBinding) {
    super(403, "PLUGIN_WORKSPACE_DENIED");
  }
}
/** Null means unverified credentials. Only a proven credential with a lost binding returns denied. */
export type ResolvePluginRuntime = (
  request: Request,
) => Promise<PluginWorkspaceIdentity | null | "denied" | { denied: RuntimeBinding }>;

/** Uses only the supplied transaction to lock the exact signed scope through the write. */
export type LockReceiptWorkspace = (tx: import("drizzle-orm/postgres-js").PostgresJsDatabase, scope: PluginWorkspaceIdentity, request: Request) => Promise<boolean>;

/** Runtime routes accept only the server-resolved workspace and never take a workspace ID from the caller. */
export function runtimeCatalogRoutes(
  resolve: ResolvePluginRuntime,
  identity: SystemPublicationDependencies["identity"],
  catalog: ReturnType<typeof catalogService>,
  artifacts: ReturnType<typeof artifactService>,
  receipts: ReturnType<typeof receiptRepository>,
  versionOwner: (id: string) => Promise<string | undefined>,
  limits: import("../services/inspection-types").ArchiveLimits,
  lockReceiptWorkspace?: LockReceiptWorkspace,
) {
  async function workspace(request: Request, expected?: PluginWorkspaceIdentity, includeBinding = false) {
    const found = await resolve(request);
    if (!found) throw new SubmissionError(401, "invalid-runtime-credential");
    if (found === "denied") throw new SubmissionError(403, "PLUGIN_WORKSPACE_DENIED");
    if ("denied" in found) {
      if (includeBinding) throw new BoundDenial(found.denied);
      throw new SubmissionError(403, "PLUGIN_WORKSPACE_DENIED");
    }
    const member = await identity.activeMember(found.organizationId, found.memberId);
    if (
      !member || member.userId !== found.userId ||
      (expected &&
        (Object.keys(expected) as (keyof PluginWorkspaceIdentity)[]).some((key) => expected[key] !== found[key]))
    ) {
      if (includeBinding) throw new BoundDenial({ workspaceId: found.workspaceId, instanceId: found.instanceId });
      throw new SubmissionError(403, "PLUGIN_WORKSPACE_DENIED");
    }
    return found;
  }
  const path = "/api/v1/runtime/plugins";
  const version = path + "/catalog/:id/versions/:versionId";
  return new Elysia({ name: "plugins.runtime.catalog" })
    .onError(({ code, error }) =>
      error instanceof BoundDenial
        ? Response.json(
            { code: error.code, binding: error.binding },
            { status: 403, headers: { "Cache-Control": "no-store" } },
          )
        : errorResponse(code === "VALIDATION" ? new SubmissionError(422, "invalid-runtime-input") : error),
    )
    .onAfterHandle(({ set }) => {
      set.headers["cache-control"] = "no-store";
    })
    .get(path + "/limits", async ({ request }) => {
      await workspace(request);
      return limits;
    })
    .get(path + "/context", ({ request }) => workspace(request, undefined, true))
    .get(path + "/required", async ({ request }) => {
      const scope = await workspace(request);
      const items = (await catalog.current(scope, true)).map(({ resourceId, versionId, name, packageVersion, definition }) =>
        ({ resourceId, versionId, name, packageVersion, sha256: definition.sha256 }));
      await workspace(request, scope);
      return { workspaceId: scope.workspaceId, instanceId: scope.instanceId, items };
    })
    .get(path + "/catalog", async ({ request }) => {
      const scope = await workspace(request),
        rows = await catalog.current(scope);
      await workspace(request, scope);
      return rows;
    })
    .get(
      path + "/catalog/:id/versions",
      async ({ request, params }) => catalog.history(await workspace(request), params.id.toLowerCase()),
      { params: t.Object({ id: uuid }) },
    )
    .get(
      version,
      async ({ request, params }) =>
        catalog.exact(await workspace(request), params.id.toLowerCase(), params.versionId.toLowerCase()),
      { params: versionParams },
    )
    .get(
      version + "/download",
      async ({ request, params }) => {
        const scope = await workspace(request);
        const check = () => catalog.exact(scope, params.id.toLowerCase(), params.versionId.toLowerCase());
        return artifacts.download((await check()).definition, request.signal, async () => {
          await check();
          await workspace(request, scope);
        });
      },
      { params: versionParams },
    )
    .post(
      path + "/policy",
      async ({ request }) => {
        const scope = await workspace(request);
        const result = await pluginPolicy(scope, await readPolicy(request), catalog);
        await workspace(request, scope);
        return result;
      },
      { parse: "none" },
    )
    .post(
      path + "/receipts",
      async ({ request }) => {
        const scope = await workspace(request);
        const report = await readReceipt(request);
        report.resourceId = report.resourceId.toLowerCase();
        report.versionId = report.versionId?.toLowerCase() ?? null;
        report.operationId = report.operationId?.toLowerCase() ?? null;
        if (report.versionId && (await versionOwner(report.versionId)) !== report.resourceId)
          throw new SubmissionError(422, "version-binding-mismatch");
        if (!lockReceiptWorkspace) throw new SubmissionError(503, "submission-service-unavailable");
        const receipt = await receipts.record(scope, report, (tx) => lockReceiptWorkspace(tx, scope, request));
        if (receipt) return receipt;
        // The transaction has released its connection. Classify a lost membership or a changing instance normally.
        await workspace(request, scope);
        throw new SubmissionError(503, "submission-service-unavailable");
      },
      { parse: "none" },
    );
}
