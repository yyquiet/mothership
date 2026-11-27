import { afterAll, expect, test } from "bun:test";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSkillsModule, type SkillManifest } from "@mothership/skills";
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
  failures: { name: string; error: string }[];
};
type Imported = { results: { id: string; resourceId?: string; status: "created" | "updated" | "unchanged" | "failed"; error?: string }[] };

function rootFile(name: string) {
  return `---\r\nname: ${name}\r\ndescription: >-\r\n  Review the package reference\r\n---\r\n\r\nRead the binary file.\r\n`;
}

async function setup() {
  const { db } = database!;
  const { identity, scope, cookie, request: call, signInMember } = await enterpriseFixture(db);
  const artifactRoot = await mkdtemp(join(tmpdir(), "mothership-skill-test-"));
  let pinned: string | undefined;
  const skills = createSkillsModule({ db, identity, artifactRoot,
    access: async (request: Request) => request.headers.get("Authorization") === "Bearer workspace" ? scope : null,
    allowRuntimeVersion: async (_scope, versionId) => pinned === versionId });
  const app = createApp(identity.plugin, skills.plugin);
  const path = "/api/skills";
  const request = (url: string, opts?: Parameters<typeof call>[2]) => call(app, url, { cookie, ...opts });
  const inspect = async (files: FileInput[], selectedCookie = cookie) => {
    const form = new FormData();
    form.append("paths", JSON.stringify(files.map(([name]) => name)));
    for (const [name, bytes] of files) form.append("files", new File([bytes], name.split("/").at(-1)!));
    const response = await app.handle(new Request("http://localhost" + path + "/inspect", {
      method: "POST", body: form, headers: { Cookie: selectedCookie, Origin: "http://localhost" },
    }));
    return response;
  };
  const commit = async (preview: Inspected) => {
    const response = await request(path + "/import", { body: {
      uploadId: preview.uploadId, selections: preview.packages.map(({ id }) => ({ id })),
    } });
    expect(response.status).toBe(200);
    return await response.json() as Imported;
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
    const preview = await response.json() as Inspected;
    expect(preview.failures).toEqual([]);
    expect(preview.packages[0]?.diff.added).toEqual(["SKILL.md", "references/nested/file.bin", "scripts/task.sh"]);
    expect(await skills.current(scope)).toEqual([]);
    const imported = (await commit(preview)).results[0]!;
    expect(imported.status).toBe("created");
    const url = path + "/" + imported.resourceId;
    const draft = await (await request(url)).json() as { revision: number; organizationIds: string[] };
    expect(draft.organizationIds).toEqual([]);
    const published = await request(url + "/publish", { body: { revision: draft.revision } });
    expect(published.status).toBe(200);
    const first = await published.json() as { id: string; definition: SkillManifest };
    expect(await skills.current(scope)).toEqual([]);
    const artifact = (versionId: string) => `/api/runtime/skills/${versionId}/file?path=references%2Fnested%2Ffile.bin`;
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
    expect((await commit(await duplicate.json() as Inspected)).results[0]?.status).toBe("unchanged");

    const overwriteFiles: FileInput[] = [[name + "/SKILL.md", rootFile(name)], [name + "/scripts/task.sh", "#!/bin/sh\nprintf 'changed'\n"],
      [name + "/references/notes.md", "# Notes"]];
    const pending = await (await inspect(overwriteFiles)).json() as Inspected;
    const stale = await (await inspect(overwriteFiles)).json() as Inspected;
    expect(pending.packages[0]?.diff).toEqual({ added: ["references/notes.md"], changed: ["scripts/task.sh"], removed: ["references/nested/file.bin"] });
    expect((await commit(pending)).results[0]?.status).toBe("updated");
    expect((await commit(stale)).results[0]?.status).toBe("failed");
    const releaseWhileDraftExists = await (await inspect([[name + ".zip", zipBytes]])).json() as Inspected;
    expect((await commit(releaseWhileDraftExists)).results[0]?.status).toBe("unchanged");
    const secondDraft = await (await request(url)).json() as { revision: number };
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
    expect((await inspect([[name + "/SKILL.md", rootFile(name)], [name + "/Dir/x.txt", "a"], [name + "/dir/y.txt", "b"]])).status).toBe(422);
    const response = await inspect([
      ["batch/" + name + "/SKILL.md", rootFile(name)],
      ["batch/" + name + "/references/note.md", "---\nname: another-skill\ndescription: Example only\n---\n"],
      ["batch/" + another + "/SKILL.md", rootFile(another)],
      ["batch/invalid-name/SKILL.md", rootFile("directory-mismatch")],
      ["batch/oversize/SKILL.md", rootFile("oversize")],
      ["batch/oversize/raw.bin", new Uint8Array(20 * 1024 * 1024 + 1)],
    ]);
    expect(response.status).toBe(200);
    const preview = await response.json() as Inspected;
    expect(preview.packages.map(({ name }) => name).sort()).toEqual([another, name]);
    expect(preview.failures.map(({ name }) => name).sort()).toEqual(["invalid-name", "oversize"]);
    const first = await request(path + "/import", { body: {
      uploadId: preview.uploadId, selections: [{ id: preview.packages[0]!.id }],
    } });
    expect((await first.json() as Imported).results[0]?.status).toBe("created");
    expect((await commit(preview)).results.map(({ status }) => status)).toEqual(["failed", "created"]);
  } finally { await fixture.cleanup(); }
});
