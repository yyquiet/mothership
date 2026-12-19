import { and, eq, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { extensionFile, installation } from "../../db/schema";
import { ExtensionError } from "../types";

/** 旧路径没有记录，删除后保留空指针。发布与停用共用安装行锁，不在事务里访问对象存储。 */
export function fileIndex(db: PostgresJsDatabase) {
  async function lookup(tx: PostgresJsDatabase, id: string, path: string): Promise<string | null | undefined> {
    const [file] = await tx.select({ objectId: extensionFile.objectId }).from(extensionFile)
      .where(and(eq(extensionFile.installationId, id), eq(extensionFile.path, path)));
    return file?.objectId;
  }
  return {
    lookup: (id: string, path: string) => lookup(db, id, path),
    list: async (id: string, prefix: string) => db.select({ path: extensionFile.path, objectId: extensionFile.objectId })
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
