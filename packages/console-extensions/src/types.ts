import type { createIdentityModule } from "@mothership/identity";
import type { ObjectStore } from "@mothership/oss";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
/** Infrastructure retained by the application until all fibers have drained. */
export interface Dependencies {
  db: PostgresJsDatabase;
  identity: Pick<ReturnType<typeof createIdentityModule>, "actor">;
  objectStore: ObjectStore | null;
  origin: string;
  secret: string;
  safe?: boolean;
}
/** Only host-authored messages cross the HTTP boundary. */
export class ExtensionError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
