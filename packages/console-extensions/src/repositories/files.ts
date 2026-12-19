import { and, eq, gt, isNotNull, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { extensionFile, installation } from "../../db/schema";
import { ExtensionError } from "../types";

/** 仅供停机副本转换。先逐项回写、核验，全部成功后一次提交；中断时保留完整索引用于重试。 */
export async function restoreLegacyPaths(db: PostgresJsDatabase, restore: (row: typeof extensionFile.$inferSelect) => Promise<void>) {
  return db.transaction(async tx => {
    await tx.execute(sql`lock table ${extensionFile} in share row exclusive mode nowait`);
    const [pending] = await tx.select({ id: installation.id }).from(installation).where(isNotNull(installation.runtimeCleanup)).limit(1);
    if (pending) throw Error("Extension cleanup pending");
    let cursor: string | undefined;
    let converted = 0;
    for (;;) {
      const rows = await tx.select().from(extensionFile).where(cursor ? gt(extensionFile.id, cursor) : undefined)
        .orderBy(extensionFile.id).limit(100);
      if (!rows.length) break;
      for (const row of rows) await restore(row);
      converted += rows.length;
      cursor = rows.at(-1)!.id;
    }
    // 旧控制层只写原路径。不能让未来重新升级时的索引遮蔽旧控制层接受的更新。
    if (converted) await tx.delete(extensionFile);
    return converted;
  });
}

/** 旧路径没有记录，删除后保留空指针。发布与停用共用安装行锁，不在事务里访问对象存储。 */
export function fileIndex(db: PostgresJsDatabase) {
  async function lookup(tx: PostgresJsDatabase, id: string, path: string): Promise<string | null | undefined> {
    const [file] = await tx.select({ objectId: extensionFile.objectId }).from(extensionFile)
      .where(and(eq(extensionFile.installationId, id), eq(extensionFile.path, path)));
    return file?.objectId;
  }
  return {
    lookup: (id: string, path: string) => lookup(db, id, path),
    list: (id: string, prefix: string) => db.select({ path: extensionFile.path, objectId: extensionFile.objectId })
      .from(extensionFile).where(and(eq(extensionFile.installationId, id), sql`starts_with(${extensionFile.path}, ${prefix})`)),
    async replace({ id, generation }: { id: string; generation: string | null }, path: string, objectId: string | null, signal: AbortSignal) {
      signal.throwIfAborted();
      return db.transaction(async tx => {
        const [current] = await tx.select({ generation: installation.generation, desired: installation.desired })
          .from(installation).where(eq(installation.id, id)).for("update");
        if (!generation || !current?.desired || current.generation !== generation)
          throw new ExtensionError(403, "扩展已停用", "EXTENSION_DISABLED");
        const previous = await lookup(tx, id, path);
        signal.throwIfAborted();
        if (previous !== objectId) await tx.insert(extensionFile).values({ installationId: id, path, objectId })
          .onConflictDoUpdate({ target: [extensionFile.installationId, extensionFile.path], set: { objectId } });
        signal.throwIfAborted();
        return previous;
      });
    },
  };
}
