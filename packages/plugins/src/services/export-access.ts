import { createHmac, timingSafeEqual } from "node:crypto";
import { can } from "@mothership/authorization";
import { systemPublicationTransaction, type SystemPublicationDependencies } from "@mothership/publications";
import type { PluginWorkspaceIdentity } from "../../contracts";
import { freshAt } from "../repositories/receipts";
import type { ExportRepository, ExportRow } from "../repositories/app-exports";
import { SubmissionError, type VerifyUploadProof } from "./submission-types";
import type { catalogService } from "./catalog";
import { publicationStore } from "./publication-store";
import type {
  AppExportContext,
  AppExportDependencies,
  AppExportRuntime,
  AppExportScope,
  ExportInput,
} from "./export-input";

export const missing = () => new SubmissionError(404, "not-found");
const denied = () => new SubmissionError(403, "permission-denied");
export const expired = () => new SubmissionError(410, "APP_EXPORT_EXPIRED");

/** Domain separation prevents a proof issued for plugin submissions authorizing an export. */
export const handoff = (row: ExportRow) =>
  createHmac("sha256", row.proofId)
    .update("app-export/v1/" + row.id + "/" + row.attempt)
    .digest("hex");
export function runtimeMatches(row: ExportRow, host: AppExportRuntime) {
  const i = host.identity;
  if (
    i.userId !== row.userId ||
    i.workspaceId !== row.workspaceId ||
    i.instanceId !== row.instanceId ||
    i.organizationId !== row.organizationId ||
    i.memberId !== row.memberId
  )
    throw missing();
  if (!/^[a-f0-9]{64}$/.test(host.token) || !timingSafeEqual(Buffer.from(handoff(row)), Buffer.from(host.token)))
    throw new SubmissionError(403, "upload-token-invalid");
}

export type ExportAccessOptions = AppExportDependencies & {
  identity: SystemPublicationDependencies["identity"];
  verifyUploadProof: VerifyUploadProof;
  catalog: ReturnType<typeof catalogService>;
};

export function exportAccess(options: ExportAccessOptions) {
  async function authorized(repo: ExportRepository, scope: AppExportScope) {
    if (!(await options.verifyWorkspace(scope, repo.db))) return false;
    const member = await options.identity.activeMember(scope.organizationId, scope.memberId, repo.db);
    return (
      member?.userId === scope.userId &&
      member.generation === scope.generation &&
      can(member, "plugin.export", { organizationId: scope.organizationId })
    );
  }
  async function browser(repo: ExportRepository, ctx: AppExportContext) {
    if (!(await ctx.verify(repo.db))) throw new SubmissionError(401, "workspace-access-expired");
    if (!(await authorized(repo, ctx.identity))) throw denied();
  }
  async function proof(repo: ExportRepository, row: ExportRow) {
    const { organizationId, userId, memberId, workspaceId, instanceId, id: uploadId, proofId } = row;
    return (
      (await options.verifyUploadProof(
        { organizationId, userId, memberId, workspaceId, instanceId, uploadId, proofId },
        repo.db,
      )) && (await authorized(repo, row))
    );
  }
  /** Resolve indirect dependency pins outside the transaction. Their final grant check shares the commit connection. */
  async function enterprise(scope: PluginWorkspaceIdentity, input: ExportInput) {
    const refs: { versionId: string; resourceId: string; kind: string }[] = [];
    for (const plugin of input.plugins) {
      if (plugin.source !== "enterprise") continue;
      const versionId = plugin.versionId!,
        resourceId = plugin.resourceId!;
      const { row, pins } = await options.catalog.assess(scope, resourceId, versionId, false);
      if (!row) throw denied();
      const d = row.version.definition;
      if (
        d.packageName !== plugin.name ||
        d.packageVersion !== plugin.version ||
        d.sha256 !== plugin.sha256 ||
        d.size !== plugin.size
      )
        throw new SubmissionError(409, "artifact-changed");
      refs.push({ versionId, resourceId, kind: "plugin" }, ...(pins ?? []));
    }
    const personal = input.plugins.filter((p) => p.source !== "enterprise");
    return async (repo: ExportRepository, installed: boolean) => {
      if (await repo.managedArchive(personal)) throw denied();
      if (installed && refs.length) {
        const reported = await repo.installations(
          scope.workspaceId,
          input.plugins.map((p) => p.name),
        );
        for (const plugin of input.plugins) {
          const receipt = reported.find((r) => r.name === plugin.name)?.installation;
          if (plugin.source !== "enterprise") continue;
          if (
            !receipt ||
            receipt.versionId !== plugin.versionId ||
            receipt.resourceId !== plugin.resourceId ||
            receipt.instanceId !== scope.instanceId ||
            !freshAt(receipt.observedAt) ||
            receipt.policy !== "allowed" ||
            !["running", "disabled", "restart-required"].includes(receipt.observed)
          )
            throw denied();
        }
      }
      if (!refs.length) return;
      await systemPublicationTransaction(repo.db, async (tx) => {
        const store = publicationStore(tx, {
          ...options.identity,
          activeMember: (org, id) => options.identity.activeMember(org, id, tx),
        });
        const grants = await store.authorizedVersions(scope, [...new Set(refs.map((r) => r.versionId))]);
        if (
          !refs.every((r) =>
            grants.some((g) => g.versionId === r.versionId && g.resourceId === r.resourceId && g.kind === r.kind),
          )
        )
          throw denied();
      });
    };
  }
  return { browser, proof, authorized, enterprise };
}
