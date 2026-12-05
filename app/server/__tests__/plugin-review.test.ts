import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { pluginCompatibility } from "@mothership/dsh-integration/plugin-compatibility";
import { createPluginsModule } from "@mothership/plugins";
import type { PluginDefinition } from "@mothership/plugins/contracts";
import { pluginArtifact, pluginMaintainer, pluginOperation, pluginSubmission } from "@mothership/plugins/db";
import { createSystemPublications } from "@mothership/publications";
import { createApp } from "../app";
import { openDatabase } from "../db/database";
import { enterpriseFixture } from "./enterprise-fixture";
import { temporaryDatabase } from "./temporary-database";

const url = process.env.MOTHERSHIP_TEST_DATABASE_URL;
const admin = url ? openDatabase(url).client : null;
const dbTest = test.skipIf(!admin);
const uuid = () => crypto.randomUUID();
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const author = {
  userId: "plugin-author",
  organizationId: uuid(),
  workspaceId: uuid(),
  memberId: uuid(),
  instanceId: uuid(),
};
let catalog: Awaited<ReturnType<typeof temporaryDatabase>>;
let fixture: Awaited<ReturnType<typeof enterpriseFixture>>;
let mod: ReturnType<typeof createPluginsModule>;
let app: ReturnType<typeof createApp>;
const publications = () =>
  createSystemPublications<PluginDefinition>({ db: catalog.db, identity: fixture.identity, kind: "plugin" });

beforeAll(async () => {
  if (!url || !admin) return;
  catalog = await temporaryDatabase(url, admin);
  fixture = await enterpriseFixture(catalog.db);
  mod = createPluginsModule({
    db: catalog.db,
    identity: fixture.identity,
    objectStore: null,
    compatibility: pluginCompatibility,
    verifyUploadProof: async () => false,
    resolveRuntime: async () => null,
  });
  app = createApp(fixture.identity.plugin, mod.plugin);
});
afterAll(async () => {
  await catalog?.[Symbol.asyncDispose]();
  await admin?.end();
});

/** Start at the committed B2 boundary, with a frozen submission and independently recorded artifact digest. */
async function candidate(
  changes: {
    resourceId?: string;
    packageName?: string;
    version?: string;
    userId?: string;
    name?: string;
    notes?: string;
    submittedAt?: string;
  } = {},
) {
  const id = uuid(),
    artifactId = uuid(),
    sha256 = hash(artifactId);
  const packageName = changes.packageName ?? "@example/p." + id,
    packageVersion = changes.version ?? "1.0.0";
  const userId = changes.userId ?? author.userId,
    resourceId = changes.resourceId ?? null;
  const name = changes.name ?? "Frozen name",
    notes = changes.notes ?? "Frozen notes";
  const definition: PluginDefinition = {
    artifactId,
    packageName,
    packageVersion,
    sha256,
    size: 42,
    description: "Frozen",
    dshRange: "^1",
    format: 1,
    dependencies: [],
    files: [],
    bundledDependencies: [],
  };
  const { artifactId: _id, ...inspected } = definition;
  await catalog.db
    .insert(pluginArtifact)
    .values({
      id: artifactId,
      objectKey: "plugins/artifacts/" + artifactId + "/package.tgz",
      uploaderId: userId,
      ...fixture.scope,
      workspaceId: author.workspaceId,
      instanceId: author.instanceId,
      tokenDigest: hash(uuid()),
      idempotencyKey: uuid(),
      intentDigest: hash(uuid()),
      expectedSha256: sha256,
      sha256,
      status: "ready",
      expectedSize: definition.size,
      size: definition.size,
      expectedPackageName: packageName,
      expectedPackageVersion: packageVersion,
      submissionName: name,
      submissionNotes: notes,
      targetResourceId: resourceId,
      inspection: { name, definition: inspected, unpackedBytes: 42 },
      expiresAt: new Date(),
    });
  await catalog.db
    .insert(pluginSubmission)
    .values({
      id,
      resourceId,
      artifactId,
      packageName,
      packageVersion,
      name,
      notes,
      definition,
      authorId: userId,
      organizationId: fixture.scope.organizationId,
      workspaceId: author.workspaceId,
      ...(changes.submittedAt ? { createdAt: new Date(changes.submittedAt) } : {}),
    });
  return {
    id,
    name,
    notes,
    packageName,
    artifactId,
    definition,
    input: {
      submissionId: id,
      submissionRevision: 1,
      resourceRevision: null as number | null,
      artifactSha256: sha256,
      operationId: uuid(),
    },
  };
}

function post(id: string, action: string, body: unknown, cookie = fixture.cookie) {
  return fixture.request(app, "/api/plugins/submissions/" + id + "/" + action, { cookie, body });
}
async function approveFirst(row: Awaited<ReturnType<typeof candidate>>) {
  const result = await post(row.id, "approve", row.input);
  expect(result.status).toBe(200);
  const version = await result.json();
  expect(version).toMatchObject({ name: row.name, notes: row.notes, definition: row.definition, number: 1 });
  return version as { resourceId: string; id: string };
}
const detail = async (id: string) =>
  (await fixture.request(app, "/api/plugins/submissions/" + id, { cookie: fixture.cookie })).json();

dbTest("administrative list, detail and rejection expose the original submission timestamp", async () => {
  const submittedAt = "2026-12-03T07:46:25.000Z";
  const row = await candidate({ submittedAt });
  const list = await fixture.request(app, "/api/plugins/submissions", { cookie: fixture.cookie });
  expect(list.status).toBe(200);
  expect(await list.json()).toContainEqual(expect.objectContaining({ id: row.id, submittedAt }));
  expect(await detail(row.id)).toMatchObject({ submittedAt });
  const input = { submissionRevision: 1, reason: "补充依赖说明", operationId: uuid() };
  const result = await post(row.id, "reject", input);
  expect(result.status).toBe(200);
  const receipt = await result.json();
  expect(receipt).toMatchObject({ submittedAt });

  // A decision recorded before submittedAt was introduced still replays with the original submission time.
  const { submittedAt: _timestamp, ...oldReceipt } = receipt;
  await catalog.db.update(pluginOperation).set({ result: oldReceipt }).where(eq(pluginOperation.operationId, input.operationId));
  expect(await (await post(row.id, "reject", input)).json()).toEqual(receipt);
});

dbTest(
  "only the signed-in administrator approves the exact frozen snapshot; first publication claims the name and has no grants",
  async () => {
    const row = await candidate({ name: "🎵".repeat(120), notes: "🎵".repeat(2000) });
    expect((await post(row.id, "approve", row.input, "")).status).toBe(401);
    expect((await post(row.id, "approve", row.input, await fixture.signInMember())).status).toBe(403);
    const switched = await fixture.request(app, "/api/plugins/submissions/" + row.id + "/approve", {
      cookie: fixture.cookie,
      body: row.input,
      headers: { "X-Mothership-Account": "some-other-account" },
    });
    expect(switched.status).toBe(409);
    const malformed = await app.handle(
      new Request("http://localhost/api/plugins/submissions/" + row.id + "/approve", {
        method: "POST",
        headers: { cookie: fixture.cookie, "content-type": "application/json" },
        body: "{",
      }),
    );
    expect(malformed.status).toBe(400);
    for (const extra of [
      { definition: {} },
      { organizationIds: [] },
      { submissionId: uuid() },
      { submissionRevision: "1" },
    ])
      expect((await post(row.id, "approve", { ...row.input, ...extra })).status).toBe(422);
    for (const changed of [{ submissionRevision: 2 }, { resourceRevision: 1 }, { artifactSha256: hash("stale") }])
      expect((await post(row.id, "approve", { ...row.input, ...changed })).status).toBe(409);

    const first = await approveFirst(row);
    const store = publications();
    expect(await store.get(fixture.actor, first.resourceId)).toMatchObject({
      currentVersionId: first.id,
      enabled: false,
      organizationIds: [],
      draft: null,
      versions: [{ id: first.id, definition: row.definition }],
    });
    expect(await detail(row.id)).toMatchObject({ status: "published", publishedVersionId: first.id, revision: 2 });
    const [owner] = await catalog.db
      .select()
      .from(pluginMaintainer)
      .where(eq(pluginMaintainer.resourceId, first.resourceId));
    expect(owner).toMatchObject({ packageName: row.packageName, userId: author.userId });
    expect((await store.history(fixture.actor, first.resourceId)).find((e) => e.operation === "publish")).toMatchObject(
      {
        userId: fixture.actor.userId,
        versionId: first.id,
        details: { actorEmail: fixture.actor.email },
      },
    );
    expect((await post(row.id, "approve", { ...row.input, artifactSha256: hash("different") })).status).toBe(409);
    expect((await post(row.id, "approve", { ...row.input, operationId: uuid() })).status).toBe(409);
    await expect(
      store.create(fixture.actor, { key: uuid(), name: "🎵".repeat(121), definition: row.definition }),
    ).rejects.toThrow("name");
    const draft = await store.create(fixture.actor, { key: uuid(), name: "Length", definition: row.definition });
    await expect(store.publishDraft(fixture.actor, draft.id, draft.revision, "🎵".repeat(2001))).rejects.toThrow(
      "notes",
    );
  },
);

dbTest("rejection requires a reason and matching pending revision; only the identical operation replays", async () => {
  const row = await candidate(),
    body = { reason: "  incomplete  ", submissionRevision: 1, operationId: uuid() };
  expect((await post(row.id, "reject", body, await fixture.signInMember())).status).toBe(403);
  for (const reason of [" ", "", "🚀".repeat(2001), "bad\u0000input"])
    expect((await post(row.id, "reject", { ...body, reason })).status).toBe(422);
  expect((await post(row.id, "reject", { ...body, submissionRevision: 2 })).status).toBe(409);
  const rejected = await post(row.id, "reject", body);
  expect(rejected.status).toBe(200);
  const result = await rejected.json();
  expect(result).toMatchObject({ id: row.id, reason: "incomplete", status: "rejected", revision: 2 });
  expect(await (await post(row.id, "reject", body)).json()).toEqual(result);
  expect((await post(row.id, "reject", { ...body, reason: "changed" })).status).toBe(409);
  expect((await post(row.id, "approve", { ...row.input, operationId: body.operationId })).status).toBe(409);
  expect((await post(row.id, "approve", row.input)).status).toBe(409);
});

dbTest(
  "updates require a current revision, the claimed package author, and SemVer above every published version",
  async () => {
    const initial = await candidate(),
      first = await approveFirst(initial);
    const store = publications();
    let entry = (await store.get(fixture.actor, first.resourceId))!;
    entry = await store.setOrganizations(fixture.actor, entry.id, [fixture.scope.organizationId], entry.revision);
    entry = await store.setEnabled(fixture.actor, entry.id, true, entry.revision);
    const opts = { packageName: initial.packageName, resourceId: entry.id };
    for (const [change, status] of [
      [{ ...opts, resourceId: undefined, version: "3.0.0" }, 409],
      [{ ...opts, userId: "other", version: "2.0.0" }, 403],
      [{ ...opts, packageName: "@wrong/name", version: "2.0.0" }, 409],
      [{ ...opts, version: "1.0.0+other" }, 409],
      [{ ...opts, version: "0.9.9" }, 409],
    ] as const) {
      const bad = await candidate(change);
      expect(
        (await post(bad.id, "approve", { ...bad.input, resourceRevision: change.resourceId ? entry.revision : null }))
          .status,
      ).toBe(status);
      expect(
        (await post(bad.id, "reject", { submissionRevision: 1, reason: "invalid", operationId: uuid() })).status,
      ).toBe(200);
    }
    const next = await candidate({ ...opts, version: "1.1.0" });
    expect((await post(next.id, "approve", next.input)).status).toBe(409);
    expect((await post(next.id, "approve", { ...next.input, resourceRevision: entry.revision - 1 })).status).toBe(409);
    const input = { ...next.input, resourceRevision: entry.revision };
    const approvals = await Promise.all([post(next.id, "approve", input), post(next.id, "approve", input)]);
    expect(approvals.map((r) => r.status)).toEqual([200, 200]);
    const second = await approvals[0]!.json();
    expect(await approvals[1]!.json()).toEqual(second);
    expect(second).toMatchObject({ number: 2, resourceId: entry.id, definition: next.definition });
    expect(await (await post(initial.id, "approve", initial.input)).json()).toEqual(first);
    expect(await store.get(fixture.actor, entry.id)).toMatchObject({
      enabled: true,
      organizationIds: [fixture.scope.organizationId],
      currentVersionId: second.id,
      versions: [{ id: second.id }, { id: first.id }],
    });
    expect((await store.visible(fixture.scope, first.id))?.version.definition).toEqual(initial.definition);
    entry = (await store.get(fixture.actor, entry.id))!;
    await store.withdraw(fixture.actor, entry.id, second.id, entry.revision);
    const lower = await candidate({ ...opts, version: "1.0.9" });
    expect((await post(lower.id, "approve", { ...lower.input, resourceRevision: entry.revision + 1 })).status).toBe(
      409,
    );
  },
);

dbTest("competing approval and author withdrawal commit only one terminal state", async () => {
  const row = await candidate();
  const [a, b] = await Promise.all([
    post(row.id, "approve", row.input),
    mod.browser(
      new Request("http://localhost/_mothership/plugins/submissions/" + row.id + "/withdraw", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ revision: 1 }),
      }),
      { identity: author, verify: async () => true, issueProof: () => null },
    ),
  ]);
  expect([a.status, b.status].sort()).toEqual([200, 409]);
  expect(await detail(row.id)).toMatchObject({ revision: 2, status: a.ok ? "published" : "withdrawn" });
  expect(
    (await publications().list(fixture.actor)).filter((e) =>
      e.versions.some((v) => v.definition.artifactId === row.artifactId),
    ),
  ).toHaveLength(a.ok ? 1 : 0);
});

dbTest(
  "a final submission write failure rolls back the new version, current pointer, publication events and review operation",
  async () => {
    const original = await candidate(),
      first = await approveFirst(original);
    const store = publications(),
      before = await store.get(fixture.actor, first.resourceId),
      history = await store.history(fixture.actor, first.resourceId);
    const next = await candidate({ resourceId: first.resourceId, packageName: original.packageName, version: "2.0.0" });
    const body = { ...next.input, resourceRevision: before!.revision };
    await catalog.db.update(pluginArtifact).set({ status: "deleting" }).where(eq(pluginArtifact.id, next.artifactId));
    expect((await post(next.id, "approve", body)).status).toBe(409);
    await catalog.db.update(pluginArtifact).set({ status: "ready" }).where(eq(pluginArtifact.id, next.artifactId));
    await catalog.db.execute(
      sql`alter table plugin_submissions add constraint fail_review_commit check (status <> 'published') not valid`,
    );
    try {
      expect((await post(next.id, "approve", body)).status).toBe(503);
      expect(await detail(next.id)).toMatchObject({ status: "pending", revision: 1, publishedVersionId: null });
      expect(await store.get(fixture.actor, first.resourceId)).toEqual(before);
      expect(await store.history(fixture.actor, first.resourceId)).toEqual(history);
      expect(
        await catalog.db.select().from(pluginOperation).where(eq(pluginOperation.operationId, body.operationId)),
      ).toHaveLength(0);
    } finally {
      await catalog.db.execute(sql`alter table plugin_submissions drop constraint fail_review_commit`);
    }
    expect((await post(next.id, "approve", body)).status).toBe(200);
  },
);

dbTest(
  "two distinct approvals create one publication and replay is bound to the original administrator and submission",
  async () => {
    const row = await candidate();
    const inputs = [row.input, { ...row.input, operationId: uuid() }];
    const attempts = await Promise.all(inputs.map((body) => post(row.id, "approve", body)));
    expect(attempts.map((r) => r.status).sort()).toEqual([200, 409]);
    const winner = attempts.findIndex((r) => r.ok),
      input = inputs[winner]!;
    const version = await attempts[winner]!.json();
    const store = publications();
    expect((await store.get(fixture.actor, version.resourceId))?.versions).toHaveLength(1);
    const other = await enterpriseFixture(catalog.db);
    expect((await post(row.id, "approve", input, other.cookie)).status).toBe(409);
    const different = await candidate();
    expect((await post(different.id, "approve", { ...different.input, operationId: input.operationId })).status).toBe(
      409,
    );
    expect(await detail(different.id)).toMatchObject({ status: "pending", revision: 1 });
    const [operation] = await catalog.db
      .select()
      .from(pluginOperation)
      .where(eq(pluginOperation.operationId, input.operationId));
    expect(operation).toMatchObject({
      actorId: fixture.actor.userId,
      submissionId: row.id,
      versionId: version.id,
      resourceId: version.resourceId,
      kind: "plugin-approve",
    });
  },
);

dbTest(
  "a failed first review receipt rolls back the name claim, submission, resource and version together",
  async () => {
    const row = await candidate();
    const store = publications(),
      before = await store.list(fixture.actor);
    await catalog.db.execute(
      sql`alter table plugin_operations add constraint fail_new_receipt check (kind <> 'plugin-approve') not valid`,
    );
    try {
      expect((await post(row.id, "approve", row.input)).status).toBe(503);
      expect(await detail(row.id)).toMatchObject({
        status: "pending",
        revision: 1,
        resourceId: null,
        publishedVersionId: null,
      });
      expect(await store.list(fixture.actor)).toEqual(before);
      expect(
        await catalog.db.select().from(pluginMaintainer).where(eq(pluginMaintainer.packageName, row.packageName)),
      ).toHaveLength(0);
    } finally {
      await catalog.db.execute(sql`alter table plugin_operations drop constraint fail_new_receipt`);
    }
    await approveFirst(row);
  },
);

dbTest("reviews compare adjacent large numeric prereleases exactly, rejecting downgrade and equal precedence", async () => {
  const lower = "1.0.0-9007199254740992", higher = "1.0.0-9007199254740993";
  const initial = await candidate({ version: lower });
  const { resourceId } = await approveFirst(initial);
  const target = { resourceId, packageName: initial.packageName };
  const store = publications();
  const first = (await store.get(fixture.actor, resourceId))!;
  const upgrade = await candidate({ ...target, version: higher });
  const approved = await post(upgrade.id, "approve", { ...upgrade.input, resourceRevision: first.revision });
  expect(approved.status).toBe(200);
  expect(await approved.json()).toMatchObject({ number: 2, definition: { packageVersion: higher } });
  const current = (await store.get(fixture.actor, resourceId))!;
  for (const version of [lower, higher + "+new-build"]) {
    const blocked = await candidate({ ...target, version });
    const response = await post(blocked.id, "approve", { ...blocked.input, resourceRevision: current.revision });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ code: "version-not-new" });
    expect((await post(blocked.id, "reject", { submissionRevision: 1, reason: "version", operationId: uuid() })).status).toBe(200);
  }
  expect(await store.get(fixture.actor, resourceId)).toEqual(current);
});

dbTest("review checks JSON media type before parsing and accepts case-insensitive types", async () => {
  const row = await candidate();
  const send = (type: string, body: string) => app.handle(new Request("http://localhost/api/plugins/submissions/" + row.id + "/approve", {
    method: "POST", headers: { cookie: fixture.cookie, "content-type": type }, body,
  }));
  expect((await send("application/x-www-form-urlencoded", "%")).status).toBe(415);
  expect((await send("Application/JSON; charset=utf-8", "{")).status).toBe(400);
  expect((await send("Application/JSON; charset=utf-8", JSON.stringify(row.input))).status).toBe(200);
});
