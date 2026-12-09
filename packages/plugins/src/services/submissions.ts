import type { SubmissionRepository } from "../repositories/submissions";
import { requireBrowser, SubmissionError, type PluginBrowserContext } from "./submission-types";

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
