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
