import type { WorkspaceCleanupState } from "../../db/schema";
import type { RuntimeClient } from "../adapters/runtime";
import { workspaceCleanerProgram } from "../adapters/workspace-cleaner-program";
import { WorkspaceError, type Workspace } from "../types";

const attemptKey = "mothership.cleanup_attempt";
const unconfirmed = () => new WorkspaceError(502, "工作台数据清理尚未获得原节点的有效回执。", "SANDBOX_CLEANUP_PENDING");

/** Resumes the business-owned erasure intent through Cluster's generic, configuration-fenced node transport. */
export async function cleanupWorkspace(
  api: Pick<RuntimeClient, "node" | "native">,
  workspace: Workspace,
  image: string,
  save: (state: WorkspaceCleanupState) => Promise<void>,
): Promise<boolean> {
  let job = workspace.cleanup;
  if (job?.phase === "done") return true;
  if (!workspace.nodeId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(workspace.id) ||
      !/^[\w][\w./:@-]{0,510}$/.test(image)) throw unconfirmed();
  const node = await api.node(workspace.nodeId);
  const target = JSON.stringify([node.transportMode, node.baseUrl, node.routeHost ?? null]);
  if (node.id !== workspace.nodeId || node.poolId !== workspace.poolId || node.workspaceRoot !== workspace.nodeRoot ||
      target !== workspace.nodeTarget || !node.configurationEtag)
    throw new WorkspaceError(409, "原数据节点配置已变化，请恢复原配置后重试清理。", "SANDBOX_CLEANUP_CONFIG_CHANGED");
  if (!job) {
    job = { attemptId: crypto.randomUUID(), image, nodeEtag: node.configurationEtag, providerId: null, phase: "new" };
    await save(job);
  }
  if (job.nodeEtag !== node.configurationEtag) throw new WorkspaceError(409, "清理期间原数据节点配置已变化。", "SANDBOX_CLEANUP_NODE_CHANGED");
  const patch = async (change: Partial<WorkspaceCleanupState>) => {
    job = { ...job!, ...change };
    await save(job);
  };
  const remote = (method: string, path: string, body?: unknown) => api.native(workspace.nodeId!, path, {
    method, body: body === undefined ? undefined : JSON.stringify(body),
  }, job!.nodeEtag);
  if (job.phase === "new" && job.image !== image) await patch({ image });
  if (job.phase === "locating") {
    const query = new URLSearchParams({ metadata: new URLSearchParams({ [attemptKey]: job.attemptId }).toString(), page: "1", pageSize: "2" });
    const response = await remote("GET", "/v1/sandboxes?" + query);
    if (!response.ok) throw unconfirmed();
    const list = await response.json().catch(() => null) as { items?: { id?: string; metadata?: Record<string, string> }[]; pagination?: { hasNextPage: boolean; totalItems: number } } | null;
    if (!Array.isArray(list?.items) || list.pagination?.hasNextPage !== false || list.pagination.totalItems !== list.items.length)
      throw unconfirmed();
    if (!list.items.length) {
      // An unobserved late create stays inert and expires; it is never sent an erase request.
      await patch({ phase: "new", attemptId: crypto.randomUUID(), providerId: null });
      return false;
    }
    const helper = list.items[0];
    if (list.items.length !== 1 || !helper?.id || helper.metadata?.[attemptKey] !== job.attemptId) throw unconfirmed();
    await patch({ phase: "ready", providerId: helper.id });
  }
  if (job.phase === "new") {
    await patch({ phase: "locating" });
    const response = await remote("POST", "/v1/sandboxes", {
      image: { uri: job.image }, entrypoint: ["node", "-e", workspaceCleanerProgram, workspace.id, job.attemptId],
      timeout: 300, resourceLimits: { cpu: "250m", memory: "128Mi" }, metadata: { [attemptKey]: job.attemptId },
      volumes: [
        { name: "workspace", host: { path: `workspaces/${workspace.id}` }, mountPath: "/mnt/workspace", readOnly: false },
        { name: "workspace-root", host: { path: "." }, mountPath: "/mnt/workspace-root", readOnly: true },
      ],
    });
    if (!response.ok) throw unconfirmed();
    const created = await response.json().catch(() => null) as { id?: unknown } | null;
    if (typeof created?.id !== "string" || !created.id) throw unconfirmed();
    await patch({ phase: "ready", providerId: created.id });
  }
  const path = "/v1/sandboxes/" + encodeURIComponent(job.providerId!);
  if (job.phase === "ready") {
    const response = await remote("POST", path + "/proxy/3080/verified-root/" + job.attemptId);
    if (!response.ok) {
      const status = await remote("GET", path);
      if (status.status === 404) {
        await patch({ phase: "new", attemptId: crypto.randomUUID(), providerId: null });
        throw unconfirmed();
      }
      if (status.ok && [404, 502, 503, 504].includes(response.status)) return false;
      throw unconfirmed();
    }
    const proof = await response.json().catch(() => null) as { attempt_id?: unknown; empty?: unknown } | null;
    if (proof?.attempt_id !== job.attemptId || proof.empty !== true) throw unconfirmed();
    await patch({ phase: "verified" });
  }
  const removed = await remote("DELETE", path);
  if (!removed.ok && removed.status !== 404) throw unconfirmed();
  const status = await remote("GET", path);
  if (status.status !== 404) { if (status.ok) return false; throw unconfirmed(); }
  await patch({ phase: "done" });
  return true;
}
