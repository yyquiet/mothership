import { eq, sql } from "drizzle-orm";
import type { PostgresJsDatabase as DB } from "drizzle-orm/postgres-js";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { artifact, extensionEvent, installation, servicePolicy } from "../../db/schema";
import { ExtensionError, loadError } from "../errors";
import type { BindingPolicy, ServiceBindings } from "../../contracts";
import { emptyPolicy, propagate, resolveServices, validateChange, type Plan, type ServiceNode } from "../services/service-plan";

export const selectionLock = sql`select pg_advisory_xact_lock(78269134)`;
const change = z.strictObject({ revision: z.int().nonnegative(), id: z.string().min(1).max(320),
  kind: z.enum(["default", "override", "background"]), provider: z.string().min(1).max(128).nullable(),
  methods: z.array(z.string().max(64)).max(64).optional() });
const conflict = () => loadError(409, "EXTENSION_SERVICE_CONFLICT");
const stale = () => new ExtensionError(409, "Service selection changed.", "EXTENSION_STATE_CHANGED");

// 旧 JSON 在首次写入时拆分。回退快照未保存正式来源，不能猜成临时提供方，否则停用会误删下限。
function readPolicy(stored?: BindingPolicy): BindingPolicy {
  if (!stored) return emptyPolicy();
  if (Object.hasOwn(stored, "floors")) return stored;
  type Floor = NonNullable<BindingPolicy["applied"][string]["temporary"]>;
  type Previous = Floor & { provider: string; version: string; fallback?: { floor?: Floor } };
  const policy = { ...emptyPolicy(), ...stored, applied: {} as BindingPolicy["applied"] };
  for (const [id, entry] of Object.entries(stored.applied as Record<string, Previous>)) {
    const { provider, version, fallback, ...floor } = entry;
    if (!fallback) policy.floors[id] = { provider, ...floor };
    else if (fallback.floor) policy.floors[id] = { provider: null, ...fallback.floor };
    policy.applied[id] = { provider, version, ...(fallback && { temporary: floor }) };
  }
  return policy;
}

/** 服务声明与制品一同保存。管理与启动共用选择锁，RPC 只读取本次启动发布的不可变计划。 */
export function serviceBindings(db: DB, builtins: ServiceNode[]) {
  async function state(tx: DB = db) {
    const [row] = await tx.select().from(servicePolicy);
    return { id: row?.id, revision: row?.revision ?? 0, policy: readPolicy(row?.policy) };
  }
  async function save(tx: DB, previous: Awaited<ReturnType<typeof state>>, policy: BindingPolicy) {
    const values = { revision: previous.revision + 1, policy };
    if (previous.id) await tx.update(servicePolicy).set(values).where(eq(servicePolicy.id, previous.id));
    else await tx.insert(servicePolicy).values(values);
    return values.revision;
  }
  async function selected(tx: DB) {
    const rows = await tx.select({ id: installation.id, key: installation.key, digest: artifact.digest, services: sql<ServiceNode["services"]>`${artifact.manifest}->'services'`,
      signatures: artifact.serviceSignatures }).from(installation).innerJoin(artifact, eq(artifact.digest, installation.desired))
      .where(sql`${artifact.manifest} ? 'services'`).orderBy(installation.key);
    return [...builtins, ...rows];
  }
  return {
    state,
    async snapshot() {
      return db.transaction(async tx => {
        await tx.execute(selectionLock);
        const { revision, policy } = await state(tx);
        return { revision, policy, nodes: await selected(tx) };
      });
    },
    // 停用和卸载只传安装 ID。即使最后选中的版本不再声明服务，也要撤销历史授权。
    async selection(tx: DB, change: ServiceNode | string, preview = false) {
      const target = typeof change === "string" ? undefined : change;
      const id = typeof change === "string" ? change : change.id;
      const nodes = await selected(tx);
      const participates = !!target?.services || nodes.some(n => n.id === id);
      if (target && !participates) return;
      const current = await state(tx);
      const { applied, floors, grants } = current.policy;
      let revoked = false;
      if (!target) {
        // 保留提供方选择，避免静默改投其他实现；授权和成功快照不能随重装恢复。
        for (const entries of [applied, floors, grants]) {
          for (const [key, entry] of Object.entries(entries)) {
            if (!key.startsWith(id + "/") && entry.provider !== id) continue;
            delete entries[key];
            revoked = true;
          }
        }
        if (!participates) {
          if (revoked) await save(tx, current, current.policy);
          return;
        }
      }
      const next = nodes.filter(n => n.id !== id);
      if (target?.services) next.push(target);
      const before = resolveServices(nodes, current.policy);
      const after = resolveServices(next, current.policy);
      // 首次发布前，第二家兼容实现可以加入候选；未绑定的消费者必须等管理员选择。
      if (target && !nodes.some(n => n.id === target.id)) {
        for (const link of after.links) if (link.issue === "ambiguous" && !current.policy.pins[link.id])
          before.blocked.add(link.consumer);
        propagate(before.links, before.blocked);
      }
      validateChange(before, after);
      // 新安装可等待管理员补齐必选依赖；升级不能破坏已有消费者，也不能继承不同安装的授权。
      if (preview) return;
      // 升级移除的依赖、方法或服务版本不能在以后切回旧包时自动恢复授权。
      if (target) {
        const retained = new Map(after.links.map(link => [link.id, link.background]));
        for (const [key, grant] of Object.entries(grants)) {
          if (!key.startsWith(id + "/") && grant.provider !== id) continue;
          const methods = retained.get(key);
          if (methods?.length) grant.methods = methods;
          else delete grants[key];
        }
      }
      await save(tx, current, current.policy);
    },
    async publish(tx: DB, revision: number, policy: BindingPolicy) {
      const current = await state(tx);
      if (current.revision !== revision) throw stale();
      // 修订号只标识管理意图；启动自行写入的成功快照不能使重启凭据失效。
      if (isDeepStrictEqual(current.policy, policy)) return;
      if (current.id) await tx.update(servicePolicy).set({ policy }).where(eq(servicePolicy.id, current.id));
      else await tx.insert(servicePolicy).values({ policy, revision });
    },
    async overview(activeRevision: number) {
      return db.transaction(async tx => {
        await tx.execute(selectionLock);
        const { revision, policy } = await state(tx);
        const nodes = await selected(tx);
        const { links } = resolveServices(nodes, policy);
        const bindings: ServiceBindings = { revision, links, defaults: policy.defaults, overrides: policy.overrides, pending: revision !== activeRevision };
        return { bindings, nodes };
      });
    },
    async configure(input: unknown, actorId: string) {
      const parsed = change.safeParse(input);
      if (!parsed.success) throw conflict();
      const { revision, kind, id, provider, methods } = parsed.data;
      return db.transaction(async tx => {
        await tx.execute(selectionLock);
        const current = await state(tx);
        if (current.revision !== revision) throw stale();
        const nodes = await selected(tx);
        const policy = current.policy;
        const before: Plan = resolveServices(nodes, policy);
        const link = before.links.find(l => l.id === id);
        if (!link) throw conflict();
        if (kind === "background") {
          const choice = link.choices.find(c => c.id === provider);
          if (!choice || provider !== link.provider || !methods || methods.some(m => !choice.background.includes(m))) throw conflict();
          if (methods.length) policy.grants[id] = { provider: choice.id, version: choice.version, methods };
          else delete policy.grants[id];
        } else {
          const global = kind === "default";
          const key = global ? link.contract : id;
          const settings = global ? policy.defaults : policy.overrides;
          if (provider) {
            const candidates = global ? before.links.filter(item => item.contract === key) : [link];
            if (!candidates.some(item => item.choices.some(c => c.id === provider))) throw conflict();
            settings[key] = provider;
          } else delete settings[key];
          for (const consumer of before.links) {
            if (global ? consumer.contract !== key || policy.overrides[consumer.id] : consumer.id !== id) continue;
            delete policy.pins[consumer.id];
          }
        }
        const next = resolveServices(nodes, policy);
        validateChange(before, next);
        if (kind !== "background") {
          // 默认值和单独指定可以指向同一实现。只保留前后两条实际路由都允许的方法。
          for (const consumer of next.links) {
            if (kind === "default" ? consumer.contract !== link.contract || policy.overrides[consumer.id] : consumer.id !== id) continue;
            const grant = policy.grants[consumer.id];
            if (!grant) continue;
            const previous = before.routes.get(consumer.consumer)?.get(consumer.alias);
            const methods = consumer.background.filter(method => previous?.background.includes(method));
            if (methods.length) grant.methods = methods;
            else delete policy.grants[consumer.id];
          }
        }
        const result = await save(tx, current, policy);
        await tx.insert(extensionEvent).values({ actorId, action: `service-${kind}:${id}:${provider ?? "-"}:${methods?.join(",") ?? ""}` });
        return { revision: result };
      });
    },
  };
}
