import type { Manifest } from "./manifest";

export type FeatureStatus = "available" | "degraded" | "blocked";
export type FeatureState = { status: FeatureStatus; reason?: "dependency" };
export type FeatureDependency = { key: string; optional: boolean; via?: string; schedulerSource?: string };

/** 展开已通过校验的包内有向图。多条路径共享同一依赖时必选优先，同等强度优先展示直接声明。 */
export function featureDependencies(features: Manifest["features"], schedules?: Manifest["schedules"]) {
  const cache = new Map<string, FeatureDependency[]>();
  const owners = new Set(schedules?.map(task => task.feature));
  function resolve(id: string): FeatureDependency[] {
    const saved = cache.get(id);
    if (saved) return saved;
    const feature = features![id];
    const result = new Map<string, FeatureDependency>();
    function add(key: string, optional: boolean, via?: string, source?: string) {
      // via 用于展示第一跳。任务以实际绑定的功能为准，不能合并两个不同来源的调度开关。
      const schedulerSource = key === "scheduler" ? (source && owners.has(source) ? source : owners.has(id) ? id : source ?? id) : undefined;
      const identity = schedulerSource ? key + ":" + schedulerSource : key;
      const old = result.get(identity);
      if (!old || (old.optional && !optional) || (old.optional === optional && old.via && !via))
        result.set(identity, { key, optional, via, ...(schedulerSource && { schedulerSource }) });
    }
    for (const kind of ["requires", "optional"] as const) for (const key of feature[kind] ?? []) {
      const optional = kind === "optional";
      if (!key.startsWith("features.")) add(key, optional);
      else {
        const child = key.slice(9);
        for (const dep of resolve(child)) add(dep.key, optional || dep.optional, child, dep.schedulerSource);
      }
    }
    const list = [...result.values()];
    cache.set(id, list);
    return list;
  }
  return Object.fromEntries(Object.keys(features ?? {}).map(id => [id, resolve(id)]));
}
