import { and, desc, eq, sql } from "drizzle-orm";
import type { PostgresJsDatabase as DB } from "drizzle-orm/postgres-js";
import { entryDependencies, isSupportedManifest } from "@mothership/console-sdk";
import { artifact, extensionEvent, installation } from "../../db/schema";
import type { EventDetails } from "../../contracts";

/** 仅记录宿主解析的入口与受控码。一次请求可有多次拒绝，追踪号不能复用重启幂等键。 */
export async function recordDenial(db: DB, item: { id: string; digest: string }, actorId: string | undefined,
  trace: string, entry: string, code: string, reasons?: EventDetails["reasons"]) {
  // 拒绝已生效，审计写入失败不能覆盖拒绝码或改变任务跳过语义。授权变更仍与审计同事务提交。
  try {
    await db.insert(extensionEvent).values({ installationId: item.id, digest: item.digest, actorId, action: "denied",
      details: { entry, trace, code, reasons } });
  } catch {
    console.warn("[extension] Failed to record denial", item.id, trace, code);
  }
}

/** 关联当时的不可变制品，停用、卸载后仍能按摘要查看声明，不复制配置或密钥。 */
export async function recordChange(db: DB, id: string, actorId: string, action: string, details: EventDetails, prefix: string) {
  // 停用后仍可修改授权；卸载撤权时两个运行指针都为空，用最后一次选择的版本关联声明。
  const selected = db.select({ digest: extensionEvent.digest }).from(extensionEvent)
    .where(and(eq(extensionEvent.installationId, id), sql`${extensionEvent.action} in ('select','reinstall')`))
    .orderBy(desc(extensionEvent.at), desc(extensionEvent.id)).limit(1);
  // 服务绑定编辑的是下一次发布的计划。模型授权按安装共享，优先关联当前实际运行的版本。
  const digest = prefix.startsWith("services.") ? installation.desired
    : sql`coalesce(${installation.running}, ${installation.desired}, (${selected}))`;
  const [row] = await db.select({ digest: artifact.digest, manifest: artifact.manifest }).from(installation)
    .leftJoin(artifact, eq(artifact.digest, digest)).where(eq(installation.id, id));
  const graph = row.manifest && isSupportedManifest(row.manifest) ? entryDependencies(row.manifest) : {};
  const entries = Object.keys(graph).filter(key => graph[key].some(d => prefix === "models." ? d.key.startsWith(prefix) : d.key === prefix));
  await db.insert(extensionEvent).values({ installationId: id, digest: row.digest, actorId, action, details: { ...details, entries } });
}

export async function recordModelChange(tx: DB, id: string, actorId: string, change:
  { action: "grant" | "revoke"; modelId: string } | { action: "budget" | "reset"; previous: number; budget: number; paused: boolean }) {
  const { action, ...details } = change;
  await recordChange(tx, id, actorId, action, details, "models.");
}

export async function events(db: DB, id: string, filter: { entry?: string; actor?: string; action?: string; page: number }) {
  const e = extensionEvent;
  const rows = await db.select({ id: e.id, action: e.action, actorId: e.actorId, at: e.at, digest: e.digest, details: e.details })
    .from(e).where(and(eq(e.installationId, id), filter.action ? eq(e.action, filter.action) : undefined,
      filter.actor ? eq(e.actorId, filter.actor) : undefined,
      filter.entry ? sql`(${e.details}->>'entry' = ${filter.entry} or ${e.details}->'entries' ? ${filter.entry})` : undefined))
    .orderBy(desc(e.at), desc(e.id)).limit(21).offset((filter.page - 1) * 20);
  return { items: rows.slice(0, 20), more: rows.length > 20 };
}
