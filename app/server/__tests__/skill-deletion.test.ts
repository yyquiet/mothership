import { afterAll, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSkillsModule } from "@mothership/skills";
import { createApp } from "../app";
import { openDatabase } from "../db/database";
import { enterpriseFixture } from "./enterprise-fixture";
import { systemPublicationTransaction } from "@mothership/publications";
import { temporaryDatabase } from "./temporary-database";

const database = process.env.MOTHERSHIP_TEST_DATABASE_URL ? openDatabase(process.env.MOTHERSHIP_TEST_DATABASE_URL) : undefined;
afterAll(() => database?.client.end());

test.skipIf(!database)("deleting published Skills rejects old downloads and collects files without harming a recreated key", async () => {
  const { identity, cookie, actor, scope, request } = await enterpriseFixture(database!.db);
  const artifactRoot = await mkdtemp(join(tmpdir(), "skill-delete-"));
  const skills = createSkillsModule({ db: database!.db, identity, artifactRoot, access: async () => scope });
  const app = createApp(identity.plugin, skills.plugin);
  const name = "delete-" + crypto.randomUUID();
  const upload = async () => {
    const form = new FormData();
    form.append("paths", JSON.stringify([`${name}/SKILL.md`]));
    form.append("files", new File([`---\nname: ${name}\ndescription: Delete test\n---\nTest.`], "SKILL.md"));
    const preview = (await (await app.handle(new Request("http://localhost/api/skills/inspect", {
      method: "POST", headers: { Cookie: cookie, Origin: "http://localhost" }, body: form,
    }))).json()).data;
    const result = await request(app, "/api/skills/import", { cookie, body: {
      uploadId: preview.uploadId, selections: preview.packages.map(({ id }: { id: string }) => ({ id })),
    } });
    const { results } = (await result.json()).data;
    expect(results[0].status).toBe("created");
    return (await skills.get(actor, results[0].resourceId))!;
  };
  try {
    const entry = await upload();
    const version = (await (await request(app, `/api/skills/${entry.id}/publish`, { cookie, body: { revision: entry.revision } })).json()).data;
    expect(version.id).toBeString();
    const live = (await skills.get(actor, entry.id))!;
    expect((await request(app, `/api/skills/${entry.id}`, { cookie, method: "DELETE", body: { revision: live.revision } })).status).toBe(200);
    expect(await skills.get(actor, entry.id)).toBeNull();
    expect((await request(app, `/api/skills/${entry.id}/versions/${version.id}/file?path=SKILL.md`, { cookie })).status).toBe(404);
    expect(await readdir(join(artifactRoot, "objects"))).toEqual([]);
    const replacement = await upload();
    expect(replacement.id).not.toBe(entry.id);
    await skills.reconcile();
    expect((await readdir(join(artifactRoot, "objects"))).length).toBe(1);
    expect((await request(app, `/api/skills/${replacement.id}/draft/file?path=SKILL.md&revision=${replacement.revision}`, { cookie })).status).toBe(200);
    expect((await request(app, `/api/skills/${entry.id}`, { cookie, method: "DELETE", body: { revision: live.revision } })).status).toBe(200);
    expect((await readdir(join(artifactRoot, "objects"))).length).toBe(1);
  } finally { await rm(artifactRoot, { recursive: true, force: true }); }
});

test.skipIf(!database)("collection queued before a concurrent import cannot remove its newly promoted package", async () => {
  await using isolated = await temporaryDatabase(process.env.MOTHERSHIP_TEST_DATABASE_URL!, database!.client);
  const { identity, cookie, request } = await enterpriseFixture(isolated.db);
  const artifactRoot = await mkdtemp(join(tmpdir(), "skill-collection-race-"));
  const skills = createSkillsModule({ db: isolated.db, identity, artifactRoot });
  const app = createApp(identity.plugin, skills.plugin);
  const name = "concurrent-" + crypto.randomUUID();
  const form = new FormData();
  form.append("paths", JSON.stringify([`${name}/SKILL.md`]));
  form.append("files", new File([`---\nname: ${name}\ndescription: Concurrent import\n---\nKept bytes.`], "SKILL.md"));
  const preview = (await (await app.handle(new Request("http://localhost/api/skills/inspect", {
    method: "POST", body: form, headers: { Origin: "http://localhost", Cookie: cookie },
  }))).json()).data;
  let release!: () => void, locked!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const ready = new Promise<void>(resolve => { locked = resolve; });
  const blocker = systemPublicationTransaction(isolated.db, async () => { locked(); await gate; });
  let collection: Promise<void> | undefined, importing: Promise<Response> | undefined;
  // Wait on PostgreSQL's lock queue so collection definitely runs first, without timing assumptions.
  const waitForBlocked = async (count: number) => {
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      const [row] = await isolated.db.$client<{ count: string }[]>`select count(*)::text as count from pg_stat_activity
        where datname = current_database() and wait_event = 'advisory'`;
      if (Number(row!.count) >= count) return;
      await Bun.sleep(5);
    }
    throw new Error("Publication lock queue did not reach expected size");
  };
  try {
    await ready;
    collection = skills.reconcile();
    await waitForBlocked(1);
    importing = request(app, "/api/skills/import", { cookie, body: {
      uploadId: preview.uploadId, selections: preview.packages.map(({ id }: { id: string }) => ({ id })),
    } });
    await waitForBlocked(2);
    release();
    const [, result] = await Promise.all([collection, importing, blocker]);
    const { results } = (await result.json()).data;
    expect(results[0].status).toBe("created");
    const response = await request(app, `/api/skills/${results[0].resourceId}/draft/file?path=SKILL.md&revision=1`, { cookie });
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("Kept bytes.");
  } finally {
    release();
    await Promise.allSettled([blocker, collection, importing]);
    await rm(artifactRoot, { recursive: true, force: true });
  }
});
