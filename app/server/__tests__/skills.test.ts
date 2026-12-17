import { afterAll, expect, test } from "bun:test";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSkillsModule, type LegacySkillDefinition, type SkillManifest } from "@mothership/skills";
import { createApp } from "../app";
import { openDatabase } from "../db/database";
import { enterpriseFixture } from "./enterprise-fixture";

const dbUrl = process.env.MOTHERSHIP_TEST_DATABASE_URL;
const database = dbUrl ? openDatabase(dbUrl) : undefined;
afterAll(() => database?.client.end());

type FileInput = [string, string | Uint8Array<ArrayBuffer>];
type Inspected = {
  uploadId: string;
  packages: {
    id: string; name: string; existing: { id: string; revision: number } | null;
    diff: { added: string[]; changed: string[]; removed: string[] }; unchanged: boolean;
  }[];
  failures: { name: string; error: string; code?: string }[];
};
type Imported = { results: { id: string; resourceId?: string; status: "created" | "updated" | "unchanged" | "failed"; error?: string; reinspectionRequired?: boolean }[] };

function rootFile(name: string) {
  return `---\r\nname: ${name}\r\ndescription: >-\r\n  Review the package reference\r\n---\r\n\r\nRead the binary file.\r\n`;
}

async function setup(dependencyReferences?: NonNullable<Parameters<typeof createSkillsModule>[0]["dependencyReferences"]>) {
  const { db } = database!;
  const { identity, scope, cookie, request: call, signInMember } = await enterpriseFixture(db);
  const artifactRoot = await mkdtemp(join(tmpdir(), "mothership-skill-test-"));
  let pinned: string | undefined;
  const skills = createSkillsModule({ db, identity, artifactRoot, dependencyReferences,
    access: async (request: Request) => request.headers.get("Authorization") === "Bearer workspace" ? scope : null,
    allowRuntimeVersion: async (_scope, versionId) => pinned === versionId });
  const app = createApp(identity.plugin, skills.plugin);
  const path = "/api/skills";
  const request = (url: string, opts?: Parameters<typeof call>[2]) => call(app, url, { cookie, ...opts });
  const inspect = async (files: FileInput[], selectedCookie = cookie, target?: string) => {
    const form = new FormData();
    form.append("paths", JSON.stringify(files.map(([name]) => name)));
    for (const [name, bytes] of files) form.append("files", new File([bytes], name.split("/").at(-1)!));
    const response = await app.handle(new Request("http://localhost" + path + "/inspect" + (target ? `?target=${target}` : ""), {
      method: "POST", body: form, headers: { Cookie: selectedCookie, Origin: "http://localhost" },
    }));
    return response;
  };
  const commit = async (preview: Inspected) => {
    const response = await request(path + "/import", { body: {
      uploadId: preview.uploadId, selections: preview.packages.map(({ id }) => ({ id })),
    } });
    expect(response.status).toBe(200);
    return (await response.json()).data as Imported;
  };
  return { path, request, inspect, commit, skills, scope, signInMember, artifactRoot, pin: (versionId: string) => { pinned = versionId; },
    cleanup: () => rm(artifactRoot, { recursive: true, force: true }) };
}

test.skipIf(!database)("Skill imports a complete binary bundle as a private draft and preserves pinned files through overwrite", async () => {
  const fixture = await setup();
  const { path, request, inspect, commit, skills, scope, pin, artifactRoot } = fixture;
  const name = "1-guide-" + crypto.randomUUID();
  const binary = Uint8Array.of(0, 255, 253, 128, 13, 10);
  try {
    const response = await inspect([
      [`${name}/SKILL.md`, rootFile(name)],
      [`${name}/references/nested/file.bin`, binary],
      [`${name}/scripts/task.sh`, "#!/bin/sh\nprintf 'hello'\n"],
    ]);
    expect(response.status).toBe(200);
    const preview = (await response.json()).data as Inspected;
    expect(preview.failures).toEqual([]);
    expect(preview.packages[0]?.diff.added).toEqual(["SKILL.md", "references/nested/file.bin", "scripts/task.sh"]);
    expect((await skills.current(scope)).some(({ resource }) => resource.key === name)).toBe(false);
    const imported = (await commit(preview)).results[0]!;
    expect(imported.status).toBe("created");
    const url = path + "/" + imported.resourceId;
    const draft = (await (await request(url)).json()).data as { revision: number; organizationIds: string[] };
    expect(draft.organizationIds).toEqual([]);
    const check = await request(url + "/draft/check", { body: { revision: draft.revision } });
    expect(check.status).toBe(200);
    expect((await check.json()).data).toEqual({ fileCount: 3 });
    expect((await request(url + "/draft/check", { body: { revision: draft.revision + 1 } })).status).toBe(409);
    const published = await request(url + "/publish", { body: { revision: draft.revision } });
    expect(published.status).toBe(200);
    const first = (await published.json()).data as { id: string; definition: SkillManifest };
    expect((await skills.current(scope)).some(({ resource }) => resource.key === name)).toBe(false);
    const artifact = (versionId: string) => `/api/v1/runtime/skills/${versionId}/file?path=references%2Fnested%2Ffile.bin`;
    expect((await request(artifact(first.id))).status).toBe(403);
    expect((await request(artifact(first.id), { bearer: "workspace" })).status).toBe(404);
    const grant = await request(url + "/organizations", { method: "PATCH", body: { organizationIds: [scope.organizationId], revision: draft.revision + 1 } });
    expect(grant.status).toBe(200);
    expect(new Uint8Array(await (await request(artifact(first.id), { bearer: "workspace" })).arrayBuffer())).toEqual(binary);
    const downloaded = await request(url + "/versions/" + first.id + "/file?path=SKILL.md");
    expect(await downloaded.text()).toBe(rootFile(name));
    const archive = await request(url + "/versions/" + first.id + "/archive");
    expect(archive.headers.get("content-type")).toBe("application/zip");
    const zipBytes = new Uint8Array(await archive.arrayBuffer());
    const duplicate = await inspect([[name + ".zip", zipBytes]]);
    expect(duplicate.status).toBe(200);
    expect((await commit((await duplicate.json()).data as Inspected)).results[0]?.status).toBe("unchanged");

    const overwriteFiles: FileInput[] = [[name + "/SKILL.md", rootFile(name)], [name + "/scripts/task.sh", "#!/bin/sh\nprintf 'changed'\n"],
      [name + "/references/notes.md", "# Notes"]];
    const pending = (await (await inspect(overwriteFiles)).json()).data as Inspected;
    const stale = (await (await inspect(overwriteFiles)).json()).data as Inspected;
    expect(pending.packages[0]?.diff).toEqual({ added: ["references/notes.md"], changed: ["scripts/task.sh"], removed: ["references/nested/file.bin"] });
    expect((await commit(pending)).results[0]?.status).toBe("updated");
    expect((await commit(stale)).results[0]).toMatchObject({ status: "failed", code: "SKILL_REINSPECT", reinspectionRequired: true });
    const releaseWhileDraftExists = (await (await inspect([[name + ".zip", zipBytes]])).json()).data as Inspected;
    expect((await commit(releaseWhileDraftExists)).results[0]?.status).toBe("unchanged");
    const secondDraft = (await (await request(url)).json()).data as { revision: number; organizationIds: string[] };
    expect(secondDraft.organizationIds).toEqual([scope.organizationId]);
    const second = await request(url + "/publish", { body: { revision: secondDraft.revision } });
    expect(second.status).toBe(200);
    expect((await request(artifact(first.id), { bearer: "workspace" })).status).toBe(404);
    pin(first.id);
    expect(new Uint8Array(await (await request(artifact(first.id), { bearer: "workspace" })).arrayBuffer())).toEqual(binary);
    const revoked = await request(url + "/organizations", { method: "PATCH", body: { organizationIds: [], revision: secondDraft.revision + 1 } });
    expect(revoked.status).toBe(200);
    expect((await request(artifact(first.id), { bearer: "workspace" })).status).toBe(404);

    const blob = join(artifactRoot, "objects", first.definition.digest, first.definition.files.find(({ path }) => path === "SKILL.md")!.sha256);
    await chmod(blob, 0o600);
    await writeFile(blob, Buffer.alloc(Buffer.byteLength(rootFile(name)), "x"));
    expect((await request(url + "/versions/" + first.id + "/file?path=SKILL.md")).status).toBe(503);
  } finally { await fixture.cleanup(); }
});

test.skipIf(!database)("targeted Skill upload rejects batches and wrong identifiers before changing either resource", async () => {
  const fixture = await setup();
  const { path, request, inspect, commit } = fixture;
  const name = "target-" + crypto.randomUUID();
  const another = "other-" + crypto.randomUUID();
  const owned: FileInput = [`${name}/SKILL.md`, rootFile(name)];
  const wrong: FileInput = [`${another}/SKILL.md`, rootFile(another)];
  try {
    const target = (await commit((await (await inspect([owned])).json()).data as Inspected)).results[0]!.resourceId!;
    const before = (await (await request(`${path}/${target}`)).json()).data;
    const batch = await inspect([owned, wrong], undefined, target);
    expect(batch.status).toBe(422);
    expect((await batch.json()).error).toMatchObject({ message: expect.stringContaining("批量上传") });
    const mismatch = await inspect([wrong], undefined, target);
    expect(mismatch.status).toBe(422);
    expect((await mismatch.json()).error).toMatchObject({ message: expect.stringContaining("批量上传") });
    expect((await (await request(`${path}/${target}`)).json()).data).toEqual(before);
  } finally { await fixture.cleanup(); }
});

test.skipIf(!database)("legacy Skill copy materializes original files into a draft while references include ungranted pins", async () => {
  const agentId = crypto.randomUUID();
  const draftId = crypto.randomUUID();
  const fixture = await setup(async (_actor, versionIds) => {
    expect(versionIds).toEqual([publishedId]);
    return [{ agentId, agentName: "Pinned draft", agentVersionId: draftId, agentVersionNumber: null, organizationIds: [] }];
  });
  const { path, request, inspect, commit, signInMember } = fixture;
  const name = "legacy-" + crypto.randomUUID();
  const legacy: LegacySkillDefinition = { description: "Historical Skill", instructions: "# Legacy instructions", files: [{ path: "docs/tips.txt", text: "Legacy text\n" }] };
  let publishedId: string;
  try {
    const imported = (await commit((await (await inspect([[`${name}/SKILL.md`, rootFile(name)]])).json()).data as Inspected)).results[0]!;
    const url = `${path}/${imported.resourceId}`;
    const initial = (await (await request(url)).json()).data as { revision: number };
    const release = await request(url + "/publish", { body: { revision: initial.revision, notes: "Original release" } });
    expect(release.status).toBe(200);
    publishedId = ((await release.json()).data as { id: string }).id;
    await database!.client`update system_resource_versions set definition = ${JSON.stringify(legacy)}::jsonb where id = ${publishedId}`;

    const response = await request(url + `/versions/${publishedId}/copy-draft`, { body: { revision: initial.revision + 1 } });
    expect(response.status).toBe(200);
    expect((await response.json()).data).toMatchObject({ currentVersionId: publishedId, organizationIds: [],
      draft: { definition: { format: 1, name, files: [{ path: "SKILL.md" }, { path: "docs/tips.txt" }] } },
      versions: [{ id: publishedId, notes: "Original release", definition: legacy }],
    });
    const entrypoint = await request(url + "/draft/file?path=SKILL.md");
    expect(entrypoint.status).toBe(200);
    expect(await entrypoint.text()).toContain(`name: ${name}\n`);
    expect(await (await request(url + "/draft/file?path=docs%2Ftips.txt")).text()).toBe("Legacy text\n");
    expect((await request(url + "/draft/archive")).headers.get("content-type")).toBe("application/zip");
    expect((await request(url + "/draft/check", { body: { revision: initial.revision + 2 } })).status).toBe(200);
    const references = await request(url + "/references");
    expect(references.status).toBe(200);
    expect((await references.json()).data).toEqual([{ agentId, agentName: "Pinned draft", agentVersionId: draftId, agentVersionNumber: null, organizationIds: [] }]);
    expect((await request(url + "/references", { cookie: await signInMember() })).status).toBe(403);
  } finally { await fixture.cleanup(); }
});

test.skipIf(!database)("Skill SVG uses a sandboxed image response and downloads as an attachment", async () => {
  const fixture = await setup();
  const { path, request, inspect, commit } = fixture;
  const name = "svg-" + crypto.randomUUID();
  try {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><script>/* never executed in image mode */</script></svg>';
    const imported = (await commit((await (await inspect([[`${name}/SKILL.md`, rootFile(name)], [`${name}/diagram.svg`, svg]])).json()).data as Inspected)).results[0]!;
    const url = `${path}/${imported.resourceId}/draft/file?path=diagram.svg`;
    const preview = await request(url + "&preview=image");
    expect(preview.status).toBe(200);
    expect(preview.headers.get("content-type")).toBe("image/svg+xml");
    expect(preview.headers.get("content-security-policy")).toBe("sandbox; default-src 'none'");
    const download = await request(url);
    expect(download.headers.get("content-disposition")).toStartWith("attachment;");
    expect(await download.text()).toBe(svg);
  } finally { await fixture.cleanup(); }
});

test.skipIf(!database)("Skill inspection rejects ambiguous paths and reports invalid packages alongside valid packages", async () => {
  const fixture = await setup();
  const { path, request, inspect, commit, signInMember } = fixture;
  const name = "valid-" + crypto.randomUUID();
  const another = "another-" + crypto.randomUUID();
  try {
    const member = await signInMember();
    expect((await request(path, { cookie: member })).status).toBe(403);
    expect((await inspect([[name + "/SKILL.md", rootFile(name)]], member)).status).toBe(403);
    for (const unsafe of ["../escape", "/absolute", "folder\\bad", name + "/nested/../escape"]) {
      expect((await inspect([[name + "/SKILL.md", rootFile(name)], [unsafe, "bad"]])).status).toBe(422);
    }
    expect((await inspect([[name + "/SKILL.md", rootFile(name)], [name + "/Dir/x.txt", "a"], [name.toUpperCase() + "/dir/y.txt", "b"]])).status).toBe(422);
    const response = await inspect([
      ["batch/" + name + "/SKILL.md", rootFile(name)],
      ["batch/" + name + "/references/note.md", "---\nname: another-skill\ndescription: Example only\n---\n"],
      ["batch/" + another + "/SKILL.md", rootFile(another)],
      ["batch/invalid-name/SKILL.md", rootFile("directory-mismatch")],
      ["batch/conflicting/SKILL.md", rootFile("conflicting")],
      ["batch/conflicting/Logo.png", "a"], ["batch/conflicting/logo.png", "b"],
      ["batch/oversize/SKILL.md", rootFile("oversize")],
      ["batch/oversize/raw.bin", new Uint8Array(20 * 1024 * 1024 + 1)],
    ]);
    expect(response.status).toBe(200);
    const preview = (await response.json()).data as Inspected;
    expect(preview.packages.map(({ name }) => name).sort()).toEqual([another, name]);
    expect(preview.failures.map(({ name }) => name).sort()).toEqual(["conflicting", "invalid-name", "oversize"]);
    const failed = Object.fromEntries(preview.failures.map(item => [item.name, item]));
    expect(failed.conflicting.code).toBe("SKILL_PATH_CONFLICT");
    expect(failed["invalid-name"].code).toBe("SKILL_DIRECTORY_MISMATCH");
    expect(failed.oversize).toMatchObject({ code: "SKILL_FILE_SIZE_LIMIT", details: { params: { maxBytes: 20 * 1024 * 1024 } } });
    const first = await request(path + "/import", { body: {
      uploadId: preview.uploadId, selections: [{ id: preview.packages[0]!.id }],
    } });
    expect(((await first.json()).data as Imported).results[0]?.status).toBe("created");
    expect((await commit(preview)).results.map(({ status }) => status)).toEqual(["failed", "created"]);
  } finally { await fixture.cleanup(); }
});

test.skipIf(!database)("draft bytes and ZIP downloads stay bound to the revision of the displayed manifest", async () => {
  const fixture = await setup();
  const { path, request, inspect, commit } = fixture;
  const name = "snapshot-" + crypto.randomUUID();
  const upload = async (value: string) => commit((await (await inspect([[name + "/SKILL.md", rootFile(name) + value],
    [name + "/diagram.svg", value]])).json()).data as Inspected);
  try {
    const entry = (await upload("first")).results[0]!;
    const url = path + "/" + entry.resourceId;
    const first = (await (await request(url)).json()).data as { draft: { revision: number } };
    const firstRevision = first.draft.revision;
    await upload("second");
    for (const file of ["file?path=SKILL.md&", "file?path=diagram.svg&preview=image&", "archive?"]) {
      expect((await request(url + "/draft/" + file + "revision=" + firstRevision)).status).toBe(409);
      expect((await request(url + "/draft/" + file + "revision=" + (firstRevision + 1))).status).toBe(200);
    }
    expect(await (await request(url + "/draft/file?path=diagram.svg")).text()).toBe("second");
  } finally { await fixture.cleanup(); }
});

test.skipIf(!database)("migration-era Skill keys keep their resource identity across copy, publish and uploads", async () => {
  const fixture = await setup();
  const { path, request, inspect, commit } = fixture;
  const name = "old-" + crypto.randomUUID(), oldKey = name.replace("old-", "report_writer-");
  const legacy = { description: "Reporting", instructions: "Create a report." };
  try {
    const id = (await commit((await (await inspect([[name + "/SKILL.md", rootFile(name)]])).json()).data as Inspected)).results[0]!.resourceId!;
    const artifact = "legacy-" + id.replaceAll("-", "");
    const url = path + "/" + id;
    const version = (await (await request(url + "/publish", { body: { revision: 1 } })).json()).data as { id: string };
    await database!.client`update system_resources set key = ${oldKey} where id = ${id}`;
    await database!.client`update system_resource_versions set definition = ${JSON.stringify(legacy)}::jsonb where id = ${version.id}`;
    const copied = await request(url + "/versions/" + version.id + "/copy-draft", { body: { revision: 2 } });
    expect(copied.status).toBe(200);
    expect((await copied.json()).data).toMatchObject({ key: oldKey, draft: { definition: { name: artifact } }, versions: [{ definition: legacy }] });
    expect((await request(url + "/draft/check", { body: { revision: 3 } })).status).toBe(200);
    expect((await request(url + "/publish", { body: { revision: 3 } })).status).toBe(200);
    for (const target of [id, undefined]) {
      const files: FileInput[] = [[artifact + "/SKILL.md", rootFile(artifact) + String(target)]];
      const inspected = (await (await inspect(files, undefined, target)).json()).data as Inspected;
      expect(inspected.packages[0]?.existing?.id).toBe(id);
      expect((await commit(inspected)).results[0]).toMatchObject({ status: "updated", resourceId: id });
    }
    expect((await (await request(url)).json()).data).toMatchObject({ key: oldKey, draft: { name } });
  } finally { await fixture.cleanup(); }
});

test.skipIf(!database)("Skill batch limit returns the actual bound, a safe error and the matching trace", async () => {
  const fixture = await setup();
  try {
    const files = Array.from({ length: 51 }, (_, i): FileInput => [`batch/s${i}/SKILL.md`, rootFile("s" + i)]);
    const accepted = await fixture.inspect(files.slice(0, 50));
    expect(accepted.ok).toBe(true);
    expect((await accepted.json()).data.packages).toHaveLength(50);
    const response = await fixture.inspect(files);
    expect(response.status).toBe(413);
    const body = await response.json();
    expect(body.requestId).toBe(response.headers.get("X-Request-Id"));
    expect(body.error).toEqual({ code: "SKILL_BATCH_LIMIT", message: "一次最多上传 50 个 Skill", details: { params: { limit: 50 } } });
  } finally { await fixture.cleanup(); }
});
