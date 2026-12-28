import { and, eq, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { extensionFile, installation } from "../../db/schema";
import { ExtensionError } from "../types";

/** 删除后保留空指针。发布与停用共用安装行锁，不在事务里访问对象存储。 */
export function fileIndex(db: PostgresJsDatabase) {
  const target = (id: string, path: string) => and(eq(extensionFile.installationId, id), eq(extensionFile.path, path));
  // xmin 只在短期内存票据中比较，不作为持久版本号。删除保留空指针，再创建再删除也会产生新行版本。
  const version = sql<string>`xmin::text`;
  return {
    async lookup(id: string, path: string): Promise<string | null | undefined> {
      const [file] = await db.select({ objectId: extensionFile.objectId }).from(extensionFile).where(target(id, path));
      return file?.objectId;
    },
    // COMMIT 回执丢失时先等发布事务释放安装行锁，再用新的语句快照核实唯一对象指针。
    async referenced(id: string, path: string, objectId: string) {
      return db.transaction(async tx => {
        await tx.select({ id: installation.id }).from(installation).where(eq(installation.id, id)).for("update");
        const [file] = await tx.select({ objectId: extensionFile.objectId }).from(extensionFile).where(target(id, path));
        return file?.objectId === objectId;
      });
    },
    async version(id: string, path: string): Promise<string | null> {
      const [file] = await db.select({ version }).from(extensionFile).where(target(id, path));
      return file?.version ?? null;
    },
    list: async (id: string, prefix: string) => db.select({ path: extensionFile.path, objectId: extensionFile.objectId })
      .from(extensionFile).where(and(eq(extensionFile.installationId, id), sql`starts_with(${extensionFile.path}, ${prefix})`)),
    async replace({ id, generation }: { id: string; generation: string | null }, path: string, objectId: string | null,
      signal: AbortSignal, expectedVersion?: string | null): Promise<string | null | undefined> {
      signal.throwIfAborted();
      return db.transaction(async tx => {
        const [current] = await tx.select({ generation: installation.generation, desired: installation.desired })
          .from(installation).where(eq(installation.id, id)).for("update");
        if (!generation || !current?.desired || current.generation !== generation)
          throw new ExtensionError(403, "扩展已停用", "EXTENSION_DISABLED");
        const [file] = await tx.select({ objectId: extensionFile.objectId, version }).from(extensionFile).where(target(id, path));
        signal.throwIfAborted();
        // undefined 是普通写入；null 表示签发时还没有索引行，不能覆盖此后首次提交的文件。
        if (expectedVersion !== undefined && expectedVersion !== (file?.version ?? null))
          throw new ExtensionError(409, "File changed since upload approval.", "EXTENSION_FILE_VERSION_CONFLICT");
        const previous = file?.objectId;
        if (previous !== objectId) await tx.insert(extensionFile).values({ installationId: id, path, objectId })
          .onConflictDoUpdate({ target: [extensionFile.installationId, extensionFile.path], set: { objectId } });
        signal.throwIfAborted();
        return previous;
      });
    },
  };
}
