import type { entryDependencies, Manifest, EntryState } from "@mothership/console-sdk";
import type { EntryIssue, EntryReport, ModelIssue } from "../../contracts";
import type { Dependencies } from "../types";
import type { Plan } from "./service-plan";
import { serviceAvailability } from "./service-rpc";

type Instance = { id: string; manifest: Manifest; graph: ReturnType<typeof entryDependencies> };
export type AdmissionContext = { background: boolean };
type Availability = ReturnType<typeof serviceAvailability>;

// 只看直接绑定是否可用。提供方内部的入口和权限由它自己的调用入口核验。
function serviceIssue(plan: Plan, available: Availability, id: string, alias: string, background: boolean): EntryIssue | undefined {
  const route = plan.routes.get(id)?.get(alias);
  if (!route) return "serviceMissing";
  if (!available(route.node.id)) return "serviceDown";
  if (background && !route.background.length) return "backgroundDenied";
}

function disabled(deps: Dependencies, id: string, task: { key: string; enabled?: boolean }) {
  return deps.scheduleEnabled ? !deps.scheduleEnabled(id, task.key) : task.enabled === false;
}

/** 执行只检查必选能力的本地状态。可选能力由处理器降级，实际模型、服务和文件调用仍独立鉴权。 */
export async function blockingIssues(deps: Dependencies, plan: Plan, available: Availability, item: Instance,
  key: string, context: AdmissionContext): Promise<EntryIssue[]> {
  const required = item.graph[key].filter(dep => !dep.optional);
  const issues = new Set<EntryIssue>();
  // 任务由调度器在派发时检查开关。暂停不打断已经受理的任务。
  for (const { key: dep } of required) {
    if (dep.startsWith("models.")) {
      if (!deps.models) issues.add("gatewayUnavailable");
      else for (const issue of await deps.models.issues(item.id)) issues.add(issue);
    } else if (dep.startsWith("services.")) {
      const issue = serviceIssue(plan, available, item.id, dep.slice(9), context.background);
      if (issue) issues.add(issue);
    } else if (dep.startsWith("storage.") && !deps.objectStore) issues.add("storageDown");
  }
  return [...issues];
}

/** 仅供目录和管理页展示。同一批次按安装共享消费额查询，不预测下游入口，也不缓存调用路径。 */
export function entryProjection(deps: Dependencies, plan: Plan, live: Parameters<typeof serviceAvailability>[1], preview: AbortSignal) {
  const models = new Map<string, Promise<ModelIssue[]>>();
  const available = serviceAvailability(plan, live);
  // 本地授权读取也可能失败或阻塞。仅展示路径允许降级，执行准入仍须拿到真实结果。
  async function modelIssues(id: string): Promise<ModelIssue[]> {
    if (!deps.models) return ["gatewayUnavailable"];
    if (preview.aborted) return ["modelStateUnconfirmed"];
    const expired = Promise.withResolvers<ModelIssue[]>();
    const stop = () => expired.resolve(["modelStateUnconfirmed"]);
    preview.addEventListener("abort", stop, { once: true });
    try {
      return await Promise.race([deps.models.issues(id, preview), expired.promise]);
    } catch {
      return ["modelStateUnconfirmed"];
    } finally { preview.removeEventListener("abort", stop); }
  }
  return async (item: Instance, key: string): Promise<EntryReport> => {
    const { id, manifest } = item;
    const background = key.startsWith("schedules.");
    const report: EntryReport = { status: "available", dependencies: [] };
    for (const dep of item.graph[key]) {
      const row: EntryReport["dependencies"][number] = { ...dep, issues: [] };
      if (dep.key.startsWith("models.")) {
        let query = models.get(id);
        if (!query) {
          query = modelIssues(id);
          models.set(id, query);
        }
        row.issues = await query;
      } else if (dep.key.startsWith("services.")) {
        const issue = serviceIssue(plan, available, id, dep.key.slice(9), background);
        if (issue) row.issues.push(issue);
      } else if (dep.key === "scheduler") {
        const task = manifest.schedules?.find(task => "schedules." + task.key === key);
        if (!task || disabled(deps, id, task)) row.issues.push("schedulerOff");
      } else if (dep.key.startsWith("storage.") && !deps.objectStore) row.issues.push("storageDown");
      report.dependencies.push(row);
      if (!row.issues.length || report.status === "blocked") continue;
      if (row.issues.every(issue => issue === "spendUnconfirmed" || issue === "modelStateUnconfirmed")) {
        if (report.status === "available") report.status = "unconfirmed";
      } else report.status = dep.optional ? "degraded" : "blocked";
    }
    return report;
  };
}

/** 代理范围只来自宿主解析的当前入口，不接受 Worker 指定入口。 */
export function grants(graph: Instance["graph"], entry: string) {
  return new Set(graph[entry].map(dep => dep.key));
}

export function publicState(report: EntryReport): EntryState {
  return report.status === "blocked" || report.status === "degraded" ? { status: report.status, reason: "dependency" } : { status: report.status };
}
