import { eq } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { sandbox } from "../../db/schema";

/** Bind a member in a disposable preview database to a fresh native relay instance. */
export async function createPreviewWorkspace(
  db: PostgresJsDatabase,
  member: { organizationId: string; memberId: string },
  image: string,
) {
  const instance = crypto.randomUUID();
  const [workspace] = await db
    .insert(sandbox)
    .values({
      organizationId: member.organizationId,
      memberId: member.memberId,
      instanceId: instance,
      providerId: instance,
      image,
      persistent: true,
      state: "ready",
      expiresAt: new Date(Date.now() + 12 * 3600_000),
    })
    .returning({ id: sandbox.id });
  return { workspaceId: workspace!.id, instance };
}

/** Set a known runtime lifecycle boundary on an isolated workspace for cross-service identity checks. */
export async function setPreviewWorkspaceState(db:PostgresJsDatabase,id:string,mode:"stop"|"restart"|"expired"|"ready"|"starting") {
  await db.update(sandbox).set({
    state:mode==="starting"?"starting":"ready",createPending:mode==="starting",
    operation:mode==="stop"||mode==="restart"?mode:mode==="starting"?"start":null,
    expiresAt:new Date(Date.now()+(mode==="expired"?-1000:3600000)),
  }).where(eq(sandbox.id,id));
}

/** Rebind a disposable workspace to its replacement instance while preserving its resource ID. */
export async function replacePreviewInstance(db: PostgresJsDatabase, id: string) {
  const instance = crypto.randomUUID();
  await db.update(sandbox).set({ instanceId: instance, providerId: instance }).where(eq(sandbox.id, id));
  return instance;
}
