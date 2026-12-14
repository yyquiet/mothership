import { PublicationError } from "@mothership/publications";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { DshPreferenceScope, createResourcePreferenceRepository } from "../repositories/resource-preferences";

/** Loading preferences narrow ordinary-preset composition without changing resource authorization. */
export function createResourcePreferenceService(db: PostgresJsDatabase, repository: ReturnType<typeof createResourcePreferenceRepository>) {
  return {
    list: repository.list,
    clear: repository.clear,
    async set(scope: DshPreferenceScope, id: string, enabled: boolean, revision: number,
      verify: (connection: PostgresJsDatabase) => Promise<boolean>) {
      return db.transaction(async transaction => {
        const connection = transaction as unknown as PostgresJsDatabase;
        if (!await verify(connection)) throw new PublicationError(403, "当前工作台身份已失效");
        const preference = await repository.set(connection, scope, id, enabled, revision);
        if (!preference) throw new PublicationError(409, "资源偏好已变化，请刷新后重试");
        if (!await verify(connection)) throw new PublicationError(403, "当前工作台身份已失效");
        return preference;
      });
    },
  };
}

/** Shared public methods consumed by the authenticated viewer and runtime manifest. */
export type DshResourcePreferences = ReturnType<typeof createResourcePreferenceService>;
