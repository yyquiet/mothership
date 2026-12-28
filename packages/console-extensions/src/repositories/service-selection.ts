import { isSupportedManifest } from "@mothership/console-sdk";
import { eq, or, sql } from "drizzle-orm";
import type { PostgresJsDatabase as DB } from "drizzle-orm/postgres-js";
import { artifact, installation } from "../../db/schema";
import { resolveServices, validateChange, type ServiceNode } from "../services/service-plan";

export const selectionLock = sql`select pg_advisory_xact_lock(78269134)`;

export function serviceSelection(db: DB, builtins: ServiceNode[]) {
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
    snapshot: async () => ({ nodes: await selected(db) }),
    async selection(tx: DB, change: ServiceNode | string) {
      const target = typeof change === "string" ? undefined : change;
      const id = typeof change === "string" ? change : change.id;
      const nodes = await selected(tx, target?.services ? id : undefined);
      if (!target?.services && !nodes.some(n => n.id === id)) return;
      const next = nodes.filter(n => n.id !== id);
      if (target?.services) next.push(target);
      validateChange(resolveServices(nodes), resolveServices(next));
    },
  };
}
