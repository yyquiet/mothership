import { can } from "@mothership/authorization";
import type { SystemPublicationDependencies } from "@mothership/publications";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { PluginWorkspaceIdentity } from "../../contracts";
import type { SubmissionRepository } from "../repositories/submissions";
import { requireBrowser, SubmissionError, type PluginBrowserContext } from "./submission-types";

/** Rechecks the browser and upload proof against the member, including the final write transaction. */
export function createSubmissionPermission(identity: SystemPublicationDependencies["identity"]) {
  return async (scope: PluginWorkspaceIdentity, connection?: PostgresJsDatabase) => {
    const member = await identity.activeMember(scope.organizationId, scope.memberId, connection);
    return member?.userId === scope.userId && can(member, "plugin.submit");
  };
}

/** Author queries and optimistic withdrawal of an existing pending revision. */
export function submissionService(repo: SubmissionRepository) {
  return {
    list: repo.list,
    sourceCode: repo.sourceCode,
    async detail(id: string, authorId?: string) {
      const row = await repo.byId(id, authorId);
      if (!row) throw new SubmissionError(404, "submission-not-found");
      return row;
    },
    async withdraw(id: string, ctx: PluginBrowserContext, revision: number) {
      const { userId } = ctx.identity;
      const updated = await repo.withdraw(id, userId, revision, (tx) => requireBrowser(ctx, tx));
      if (updated) return updated;
      if (!(await repo.byId(id, userId))) throw new SubmissionError(404, "submission-not-found");
      throw new SubmissionError(409, "submission-changed");
    },
  };
}
