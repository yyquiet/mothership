import { createHash } from "node:crypto";
import {
  pluginPolicyLimits,
  type PluginPolicyReply,
  type PluginPolicyRequest,
  type PluginWorkspaceIdentity,
} from "../../contracts";
import { SubmissionError } from "./submission-types";
import type { catalogService } from "./catalog";

const digest = (items: unknown[]) => createHash("sha256").update(JSON.stringify(items)).digest("hex");
/** Rejects ambiguous associations before looking up any disclosed resource or issuing partial results. */
export async function pluginPolicy(
  scope: PluginWorkspaceIdentity,
  request: PluginPolicyRequest,
  catalog: ReturnType<typeof catalogService>,
): Promise<PluginPolicyReply> {
  const items = request.items
    .map((item) => ({ resourceId: item.resourceId.toLowerCase(), versionId: item.versionId.toLowerCase() }))
    .sort((a, b) => (a.resourceId < b.resourceId ? -1 : a.resourceId > b.resourceId ? 1 : 0));
  if (
    items.length > pluginPolicyLimits.maxItems ||
    new Set(items.map((i) => i.resourceId)).size !== items.length ||
    new Set(items.map((i) => i.versionId)).size !== items.length ||
    digest(items) !== request.requestDigest
  )
    throw new SubmissionError(422, "invalid-policy-binding");
  const decisions: PluginPolicyReply["items"] = [];
  for (const item of items) {
    const { reason } = await catalog.assess(scope, item.resourceId, item.versionId);
    decisions.push({ ...item, allowed: reason === "allowed", reason });
  }
  return {
    format: 1,
    complete: true,
    generation: request.generation,
    requestDigest: request.requestDigest,
    policyDigest: digest(decisions),
    items: decisions,
  };
}
