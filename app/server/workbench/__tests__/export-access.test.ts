import { expect, test } from "bun:test";
import { createCluster, createSandboxesModule } from "@mothership/sandboxes";
import { sandbox } from "@mothership/sandboxes/db";
import { createWorkbenchesModule } from "@mothership/workbenches";
import { localWorkbenches } from "@mothership/workbenches/db";
import { member } from "@mothership/identity/db";
import { eq } from "drizzle-orm";
import { openDatabase } from "../../db/database";
import { temporaryDatabase } from "../../__tests__/temporary-database";
import { enterpriseFixture } from "../../__tests__/enterprise-fixture";
import { exportAccess } from "../export-access";

const url = process.env.MOTHERSHIP_TEST_DATABASE_URL;
test.skipIf(!url)(
  "export access survives stopping but not deletion, revocation or membership replacement",
  async () => {
    const { client } = openDatabase(url!);
    try {
      await using fixture = await temporaryDatabase(url!, client);
      const { db } = fixture;
      const { identity, scope, signInMember, cookie: admin } = await enterpriseFixture(db);
      const cloud = createSandboxesModule({
        db,
        identity,
        image: "test",
        persistent: false,
        cluster: createCluster({
          url: new URL("http://localhost"),
          key: "test",
          poolId: "test",
          cpu: 1,
          memoryMb: 512,
          diskGb: 1,
          relaySecret: "test",
        }),
      });
      const local = createWorkbenchesModule({ db, identity, platformOrigin: "http://localhost" });
      const access = exportAccess(identity, cloud.service, local.catalog);
      const cookie = await signInMember();
      const current = (await identity.activeMember(scope.organizationId, scope.memberId))!;
      const [stopped] = await db
        .insert(sandbox)
        .values({ ...scope, image: "test", persistent: false, state: "stopped" })
        .returning();
      const [device] = await db
        .insert(localWorkbenches)
        .values({
          ...scope,
          membershipGeneration: current.generation,
          name: "Local",
          targetOS: "linux",
          boundOS: "linux",
          bindingGeneration: 1,
          devicePublicKey: Buffer.from("302a300506032b6570032100" + "01".repeat(32), "hex"),
          createKey: crypto.randomUUID(),
          createRequestHash: Buffer.alloc(32),
        })
        .returning();
      const resolve = (source: "local" | "cloud", workspaceId: string, login = cookie) =>
        access.consoleContext(new Request("http://localhost/api/app-exports", { headers: { cookie: login } }), {
          source,
          workspaceId,
          organizationId: scope.organizationId,
        });
      const ctx = (await resolve("cloud", stopped!.id))!;
      const offline = (await resolve("local", device!.id))!;
      const allowed = (s: typeof ctx.identity) => db.transaction((tx) => access.verifyWorkspace(s, tx));
      expect(await allowed(ctx.identity)).toBe(true);
      expect(await db.transaction((tx) => ctx.verify(tx))).toBe(true);
      expect(await allowed(offline.identity)).toBe(true);
      expect(await allowed({ ...ctx.identity, workspaceKind: "local" })).toBe(false);
      expect(await allowed({ ...ctx.identity, workspaceId: crypto.randomUUID() })).toBe(false);
      await expect(resolve("cloud", stopped!.id, admin)).rejects.toMatchObject({ status: 404 });
      await db
        .update(localWorkbenches)
        .set({ revokedAt: new Date(), devicePublicKey: null, boundOS: null })
        .where(eq(localWorkbenches.id, device!.id));
      expect(await allowed(offline.identity)).toBe(false);
      await db.update(sandbox).set({ operation: "delete" }).where(eq(sandbox.id, stopped!.id));
      expect(await allowed(ctx.identity)).toBe(false);
      await db.update(sandbox).set({ operation: null }).where(eq(sandbox.id, stopped!.id));
      await db.update(member).set({ generation: crypto.randomUUID() }).where(eq(member.id, scope.memberId));
      expect(await allowed(ctx.identity)).toBe(false);
      expect(await db.transaction((tx) => ctx.verify(tx))).toBe(false);
      local.close();
    } finally {
      await client.end();
    }
  },
  30_000,
);
