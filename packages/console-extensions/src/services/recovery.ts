import { SdkError, validateGroupSet, type Manifest } from "@mothership/console-sdk";
import type { BindingPolicy, Candidate } from "../../contracts";
import { ExtensionError } from "../types";
import { recoverBindings, resolveServices, type Plan, type ServiceNode } from "./service-plan";

type Packages = ReadonlyMap<string, Required<Candidate>>;
const exactLimit = 8;
const maxPlans = 2 ** exactLimit;

/** 按新旧清单的全部契约连通，而不是只看已匹配的路由。跨版本缺边、可选边和共享展示约束也必须在同一组。 */
function components(nodes: ServiceNode[], targets: Packages, previous: Packages) {
  const edges = new Map<string, Set<string>>();
  const owners = new Map<string, string>();
  function join(id: string, token: string) {
    const owner = owners.get(token);
    if (!owner) owners.set(token, id);
    else if (id !== owner) {
      for (const key of [owner, id]) if (!edges.has(key)) edges.set(key, new Set());
      edges.get(owner)!.add(id);
      edges.get(id)!.add(owner);
    }
  }
  function services(id: string, declaration: ServiceNode["services"]) {
    for (const entries of [declaration?.provides, declaration?.consumes])
      for (const entry of Object.values(entries ?? {})) join(id, "service:" + entry.contract);
  }
  for (const node of nodes) services(node.id, node.services);
  for (const [id, archive] of previous) services(id, archive.manifest.services);
  for (const packages of [targets, previous]) for (const [id, { manifest }] of packages) {
    if (manifest.appearance) join(id, "brand");
    for (const group of manifest.groups ?? []) join(id, "group:" + group.key);
  }
  const groups = new Map<string, Set<string>>();
  // 只规划有回退候选的连通分量；Set 迭代会访问遍历中新增的邻居。
  for (const id of previous.keys()) {
    if (groups.has(id)) continue;
    const members = new Set([id]);
    for (const member of members) {
      groups.set(member, members);
      for (const next of edges.get(member) ?? []) members.add(next);
    }
  }
  return new Set(groups.values());
}

/** 小组完整枚举；大组优先试整体、实际失败项和提供方，再在固定预算内尝试单项调整。 */
function search(ids: string[], unavailable: Set<string>, providers: Set<string>, retained: Set<string>,
  evaluate: (choice: Set<string>) => number | undefined) {
  let best = new Set<string>();
  let kept = 0, gain = 0;
  function consider(choice: Set<string>) {
    if (!choice.size) return;
    let reuse = 0;
    for (const id of retained) if (choice.has(id)) reuse++;
    // 原进程一旦释放，本次启动不能再握手。只在原组合已不可用时才放弃已验证的回退实例。
    if (reuse < kept) return;
    const restored = evaluate(choice);
    if (restored === undefined) return;
    if (reuse > kept || restored > gain || (restored === gain && choice.size < best.size)) {
      best = choice;
      kept = reuse;
      gain = restored;
    }
  }
  if (ids.length <= exactLimit) {
    for (let mask = 1; mask < 1 << ids.length; mask++)
      consider(new Set(ids.filter((_, i) => mask & (1 << i))));
  } else {
    consider(retained);
    consider(new Set(ids));
    consider(new Set(ids.filter(id => retained.has(id) || unavailable.has(id))));
    consider(new Set(ids.filter(id => retained.has(id) || providers.has(id))));
    // 除基线和整批方案外，每个安装各试一次单独回退和一次对当前最佳方案的增减。
    for (let i = 0; i < ids.length && 5 + (i + 1) * 2 <= maxPlans; i++) {
      const id = ids[i]!;
      consider(new Set(retained).add(id));
      const next = new Set(best);
      if (!next.delete(id)) next.add(id);
      consider(next);
    }
  }
  return best;
}

/** 只计算方案，不启动或释放进程。失败目标的声明仍参与多实现判定，不能因不可用而静默改投。 */
export function planRecovery(nodes: ServiceNode[], policy: BindingPolicy, targets: Packages, previous: Packages,
  unavailable: Set<string>, baseline: Plan, runningPrevious: ReadonlySet<string>) {
  const selected = new Set<string>();
  if (!previous.size) return { selected, plan: baseline };
  const byId = new Map(nodes.map(node => [node.id, node]));
  const replacements = new Map<string, ServiceNode>();
  const providers = new Set<string>();
  for (const [id, { manifest, digest, contracts }] of previous) {
    if (manifest.services) replacements.set(id, { id, key: manifest.key, digest, services: manifest.services, signatures: contracts.services });
    if (manifest.services?.provides || byId.get(id)?.services?.provides) providers.add(id);
  }
  function resolve(members: Iterable<string>, choice: Set<string>) {
    const declared: ServiceNode[] = [];
    const absent = new Set<string>();
    const failed = new Map<string, boolean>();
    for (const id of members) {
      const node = choice.has(id) ? replacements.get(id) : byId.get(id);
      if (node) declared.push(node);
      if (choice.has(id)) failed.set(id, true);
      else if (unavailable.has(id)) absent.add(id);
    }
    return recoverBindings(declared, policy, resolveServices(declared, policy, undefined, baseline.requested), absent, failed);
  }
  for (const members of components(nodes, targets, previous)) {
    // 等价方案按稳定安装 ID 破平，不依赖包名、查询顺序或握手顺序。
    const ids = [...members].filter(id => previous.has(id) && (baseline.blocked.has(id) || runningPrevious.has(id))).sort();
    const retained = new Set(ids.filter(id => runningPrevious.has(id)));
    const best = search(ids, unavailable, providers, retained, choice => {
      try {
        const plan = resolve(members, choice);
        if (plan.cycles.length) return;
        let gain = 0, branded = false;
        const manifests: Manifest[] = [];
        for (const id of members) {
          if (plan.blocked.has(id)) {
            // 不牺牲原本健康的安装，也不切换到仍被阻塞的旧包。
            if (!baseline.blocked.has(id) || choice.has(id)) return;
            continue;
          }
          if (baseline.blocked.has(id)) gain++;
          const manifest = (choice.has(id) ? previous : targets).get(id)?.manifest;
          if (!manifest) continue;
          if (manifest.appearance && branded) return;
          branded ||= !!manifest.appearance;
          manifests.push(manifest);
        }
        validateGroupSet(manifests);
        return gain;
      } catch (error) {
        if (error instanceof ExtensionError || error instanceof SdkError) return;
        throw error;
      }
    });
    for (const id of best) selected.add(id);
  }
  // 用原始顺序生成完整路由，保留无关组件及内置调用方，不能拼接局部授权快照。
  const plan = selected.size ? resolve(new Set([...byId.keys(), ...targets.keys(), ...unavailable]), selected) : baseline;
  return { selected, plan };
}
