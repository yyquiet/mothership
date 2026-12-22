import { featureDependencies, type Manifest, type FeatureState } from "@mothership/console-sdk";
import type { FeatureIssue, FeatureReport, ModelIssue } from "../../contracts";
import type { Dependencies } from "../types";
import { ExtensionError } from "../types";
import type { Plan } from "./service-plan";
import { maxServiceHops, serviceAvailability } from "./service-rpc";
import type { ExtensionWorker } from "./worker/supervisor";

type Instance = { id: string; manifest: Manifest; graph: ReturnType<typeof featureDependencies> };
type Context = { task?: string; manual?: boolean; background?: boolean };

/** 同一次请求共享只读查询，不跨请求缓存授权。跨包仅检查公开服务对应的功能，不继承其能力。 */
export function featureProjection(deps: Dependencies, plan: Plan,
  live: ReadonlyMap<string, Instance & { generation: string; worker?: ExtensionWorker; scope: { signal: AbortSignal } }>,
  queryOptions: { signal: AbortSignal; preview?: boolean }) {
  const models = new Map<string, Promise<ModelIssue[]>>();
  const available = serviceAvailability(plan, live);
  const results = new Map<string, FeatureReport>();
  async function evaluate(item: Instance, key: string, context: Context = {}, path = new Set<string>()): Promise<FeatureReport> {
    const { id, manifest } = item;
    // RPC 按安装判环，而非按功能判环。服务结果依赖上游路径；模型查询仍在整个请求内共享。
    const ref = [id, key, context.task, context.manual, context.background].join(":");
    const cacheKey = path.size && item.graph[key].some(dep => dep.key.startsWith("services."))
      ? [...path, ref].join(">") : ref;
    const memo = results.get(cacheKey);
    if (memo) return memo;
    const report: FeatureReport = { status: "available", dependencies: [] };
    const tasks = manifest.schedules?.filter(task => task.feature === key && (!context.task || task.key === context.task)) ?? [];
    // 只有管理摘要需要合并两种主体。目录、调用和服务递归始终按真实主体独立判定。
    if (context.background === undefined && tasks.length && (manifest.operations.some(op => op.feature === key) ||
      manifest.resources.some(resource => resource.feature === key) || manifest.pages.some(page => page.feature === key) ||
      manifest.slots.some(slot => slot.feature === key) || Object.values(manifest.services?.provides ?? {}).some(service => service.feature === key))) {
      const user = await evaluate(item, key, { background: false });
      const job = await evaluate(item, key, { background: true });
      report.status = user.status === job.status ? user.status : "degraded";
      report.dependencies = user.dependencies.map((dep, i) => {
        const other = job.dependencies[i];
        if (!other.issues.length) return dep;
        return { ...other, issues: [...new Set([...dep.issues, ...other.issues])] };
      });
      results.set(cacheKey, report);
      return report;
    }
    const background = context.background ?? tasks.length > 0;
    path.add(id);
    for (const dep of item.graph[key]) {
      let partial = false;
      const issues: FeatureIssue[] = [];
      let disabledTasks: string[] | undefined;
      if (dep.key.startsWith("models.")) {
        let query = models.get(id);
        if (!query) {
          query = deps.models ? deps.models.issues(id, queryOptions) : Promise.resolve(["gatewayUnavailable"]);
          models.set(id, query);
        }
        issues.push(...await query);
      } else if (dep.key.startsWith("services.")) {
        const route = plan.routes.get(id)?.get(dep.key.slice(9));
        if (!route) issues.push("serviceMissing");
        else {
          // 当前节点也在 path 里，大小就是即将调用的这一跳序号。无功能声明的末跳同样受限。
          if (path.size > maxServiceHops || path.has(route.node.id) || !available(route.node.id)) issues.push("serviceDown");
          // 契约的 background 是允许范围，不是任务必须调用的全部方法。实际调用按授权子集逐项检查。
          if (background && !route.background.length) issues.push("backgroundDenied");
          const target = live.get(route.node.id), feature = route.offer.feature;
          if (target && feature && !issues.includes("serviceDown")) {
            const state = (await evaluate(target, feature, { background }, path)).status;
            if (state !== "available") {
              partial = !issues.length && state === "degraded";
              issues.push(partial ? "serviceDegraded" : "serviceDown");
            }
          }
        }
      } else if (dep.key === "scheduler" && !(context.manual && dep.schedulerSource === key)) {
        const affected = dep.schedulerSource === key ? tasks : manifest.schedules?.filter(t => t.feature === dep.schedulerSource) ?? [];
        disabledTasks = affected.filter(task => deps.scheduleEnabled ? !deps.scheduleEnabled(id, task.key) : task.enabled === false).map(t => t.key);
        partial = disabledTasks.length < affected.length;
        if (disabledTasks.length || !affected.length) issues.push("schedulerOff");
      } else if (dep.key.startsWith("storage.") && !deps.objectStore) issues.push("storageDown");
      const affectedTasks = background && issues.length && tasks.length && dep.key.startsWith("services.")
        ? tasks.map(task => task.key) : undefined;
      report.dependencies.push({ ...dep, issues, disabledTasks, affectedTasks });
      if (issues.length && report.status !== "blocked") {
        report.status = dep.optional || partial ? "degraded" : "blocked";
      }
    }
    path.delete(id);
    results.set(cacheKey, report);
    return report;
  }
  return evaluate;
}

/** 静态范围只来自宿主解析的入口，不信任 Worker 传入的功能名。 */
export function grants(graph: Instance["graph"], feature?: string) {
  return new Set(feature ? graph[feature].map(dep => dep.key) : []);
}

export function publicState(report: FeatureReport): FeatureState {
  return report.status === "available" ? { status: report.status } : { status: report.status, reason: "dependency" };
}

export function requireFeature(report: FeatureReport) {
  if (report.status !== "blocked") return;
  throw new ExtensionError(503, "Required feature dependency unavailable.", "EXTENSION_FEATURE_BLOCKED");
}
