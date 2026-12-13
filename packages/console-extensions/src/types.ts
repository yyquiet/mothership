import type { Builtin, ExtensionImpact } from "../contracts";
import type { Manifest } from "@mothership/console-sdk";
import type { Actor, createIdentityModule } from "@mothership/identity";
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
  builtins?: () => Builtin[];
  restart?: () => void;
  impact?: (actor: Actor, installationId: string) => Promise<ExtensionImpact>;
  protocols?: (
    installationId: string,
    connection?: PostgresJsDatabase,
  ) => Promise<ReadonlyArray<Pick<Manifest["resources"][number], "key" | "protocol" | "fields" | "inputs" | "tool">>>;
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
