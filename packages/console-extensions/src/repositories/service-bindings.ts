import { isSupportedManifest } from "@mothership/console-sdk";
import { eq, or, sql } from "drizzle-orm";
import type { PostgresJsDatabase as DB } from "drizzle-orm/postgres-js";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { artifact, extensionEvent, installation, servicePolicy } from "../../db/schema";
import { ExtensionError, loadError } from "../errors";
import { recordChange } from "./events";
import type { BindingPolicy, ServiceBindings } from "../../contracts";
import { emptyPolicy, propagate, resolveServices, validateChange, type Plan, type ServiceNode } from "../services/service-plan";

export const selectionLock = sql`select pg_advisory_xact_lock(78269134)`;
const binding = z.strictObject({ revision: z.int().nonnegative(), id: z.string().min(1).max(320), provider: z.string().min(1).max(128) });
const change = z.discriminatedUnion("kind", [
  binding.extend({ kind: z.literal("provider"), provider: binding.shape.provider.nullable() }),
  binding.extend({ kind: z.literal("background"), methods: z.array(z.string().max(64)).max(64) }),
]);
const conflict = () => loadError(409, "EXTENSION_SERVICE_CONFLICT");
const stale = () => new ExtensionError(409, "Service selection changed.", "EXTENSION_STATE_CHANGED");

/** 管理与启动共用选择锁。运行层按保存时的两端制品和代次发布方法授权，不在线改路由。 */
export function serviceBindings(db: DB, builtins: ServiceNode[]) {
  async function state(tx: DB = db) {
    const [row] = await tx.select().from(servicePolicy);
    return { id: row?.id, revision: row?.revision ?? 0, policy: row?.policy ?? emptyPolicy() };
  }
  async function save(tx: DB, previous: Awaited<ReturnType<typeof state>>, policy: BindingPolicy) {
    const values = { revision: previous.revision + 1, policy };
    if (previous.id) await tx.update(servicePolicy).set(values).where(eq(servicePolicy.id, previous.id));
    else await tx.insert(servicePolicy).values(values);
    return values.revision;
  }
  async function selected(tx: DB, includeId?: string): Promise<(ServiceNode & { generation?: string | null })[]> {
    const rows = await tx.select({ id: installation.id, key: installation.key, generation: installation.generation,
      digest: artifact.digest, manifest: artifact.manifest,
      signatures: artifact.serviceSignatures }).from(installation).innerJoin(artifact, eq(artifact.digest, installation.desired))
      .where(or(sql`${artifact.manifest} ? 'services'`, includeId ? eq(installation.id, includeId) : undefined))
      .orderBy(installation.key);
    // 旧归档保留安装身份以清理授权，但不能成为新的服务提供方或消费方。
    return [...builtins, ...rows.map(({ manifest, ...node }) => ({
      ...node, services: isSupportedManifest(manifest) ? manifest.services : undefined,
    }))];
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
      // 新版首次声明服务时，旧版也要参与前后对比；首次安装没有已选制品，仍可等待补齐依赖。
      const nodes = await selected(tx, target?.services ? id : undefined);
      const participates = !!target?.services || nodes.some(n => n.id === id);
      if (!participates) return;
      const current = await state(tx);
      const next = nodes.filter(n => n.id !== id);
      if (target?.services) next.push(target);
      const before = resolveServices(nodes, current.policy);
      const after = resolveServices(next, current.policy);
      // 首次发布前，第二家兼容实现可以加入候选；未绑定的消费者必须等管理员选择。
      if (target && !nodes.some(n => n.id === target.id)) {
        for (const link of after.links) if (link.issue === "ambiguous")
          before.blocked.add(link.consumer);
        propagate(before.links, before.blocked);
      }
      validateChange(before, after);
      // 新安装可等待管理员补齐必选依赖；升级不能破坏已有消费者，也不能继承不同安装的授权。
      if (preview) return;
      // 停用、卸载或升级不改投其他提供方。移除的方法与过期授权不能随重装或手动回退复活。
      const retained = new Map(after.links.map(link => [link.id, link.background]));
      for (const [key, entry] of Object.entries(current.policy)) {
        if (!entry.backgroundGrant) continue;
        const methods = retained.get(key);
        if (methods?.length) entry.backgroundGrant.methods = methods;
        else delete entry.backgroundGrant;
      }
      await save(tx, current, current.policy);
      return retained;
    },
    async publish(tx: DB, revision: number, policy: BindingPolicy) {
      const current = await state(tx);
      if (current.revision !== revision) throw stale();
      // 首次成功绑定没有改变管理员确认的目标，不使重启凭据失效。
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
        const bindings: ServiceBindings = { revision, links, pending: revision !== activeRevision };
        return { bindings, nodes };
      });
    },
    async configure(input: unknown, actorId: string) {
      const parsed = change.safeParse(input);
      if (!parsed.success) throw loadError(422, "EXTENSION_SERVICE_CONFLICT");
      const { revision, kind, id, provider } = parsed.data;
      return db.transaction(async tx => {
        await tx.execute(selectionLock);
        const current = await state(tx);
        if (current.revision !== revision) throw stale();
        const nodes = await selected(tx);
        const policy = current.policy;
        const before: Plan = resolveServices(nodes, policy);
        const link = before.links.find(l => l.id === id);
        if (!link) throw conflict();
        const choice = link.choices.find(c => c.id === provider);
        const previous = policy[id];
        if (parsed.data.kind === "background") {
          const { methods } = parsed.data;
          if (!choice || provider !== link.provider || methods.some(m => !choice.background.includes(m))) throw conflict();
          const entry = policy[id] ??= { provider: choice.id };
          if (methods.length) entry.backgroundGrant = { version: choice.version, methods: [...new Set(methods)] };
          else delete entry.backgroundGrant;
        } else {
          if (provider === null ? !link.optional : !choice) throw conflict();
          if (previous?.provider !== provider) policy[id] = { provider, permissionFloor: previous?.permissionFloor };
        }
        const after = resolveServices(nodes, policy);
        validateChange(before, after);
        const result = await save(tx, current, policy);
        const methods = parsed.data.kind === "background" ? parsed.data.methods : undefined;
        if (link.consumer.startsWith("builtin:")) {
          await tx.insert(extensionEvent).values({ actorId, action: `service-${kind}:${id}:${provider ?? "-"}:${methods?.join(",") ?? ""}` });
        } else await recordChange(tx, link.consumer, actorId, kind, { entry: link.alias, provider, methods }, "services." + link.alias);
        return { revision: result, kind, link: after.links.find(l => l.id === id)!, nodes };
      });
    },
  };
}
