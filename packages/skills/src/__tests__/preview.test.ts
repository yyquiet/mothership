import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SkillDefinition } from "../../contracts";
import { createSkillArtifacts } from "../repositories/artifacts";
import { digestBytes, skillManifest } from "../services/definition";
import { createSkillPreview } from "../services/preview";

const scope = { organizationId: "organization", memberId: "member" };
const resourceId = "skill";
const currentId = "current";
const oldId = "old";
const raw = Buffer.from("\uFEFF<script>alert(1)</script>\r\n你好\n");
const files = new Map([
  ["SKILL.md", raw],
  ["scripts/raw.bin", Buffer.from([0xc3, 0x28])],
  ["scripts/ascii.bin", Buffer.from("a\0b")],
  ["large.txt", Buffer.alloc(2 * 1024 * 1024 + 1, "x")],
  ["limit.txt", Buffer.alloc(2 * 1024 * 1024, "x")],
]);

function publication(versionId: string, definition: SkillDefinition) {
  return { resource: { id: resourceId, key: "example", currentVersionId: currentId },
    version: { id: versionId, number: versionId === currentId ? 2 : 1, definition } };
}

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "skill-preview-"));
  const artifacts = createSkillArtifacts(root);
  try {
    const manifest = skillManifest({ name: "example", description: "用途" }, Array.from(files, ([path, bytes]) =>
      ({ path, size: bytes.length, sha256: digestBytes(bytes) })));
    const upload = await artifacts.start(), staged = crypto.randomUUID();
    for (const [path, bytes] of files) {
      // An omitted blob demonstrates that oversize previews never open artifact files.
      if (path !== "large.txt") await artifacts.stageFile(upload, staged, digestBytes(bytes), bytes);
    }
    await artifacts.promote(upload, staged, manifest.digest);

    const current = publication(currentId, manifest);
    const old = publication(oldId, { description: "旧版用途", instructions: "历史指令", files: [{ path: "docs/旧.txt", text: "旧" }] });
    let pinned = false;
    let visible = true;
    let revokeOnRead = false;
    const read = createSkillPreview({
      async visible(requestScope, versionId) {
        if (!visible || requestScope.organizationId !== scope.organizationId || requestScope.memberId !== scope.memberId) return null;
        return [current, old].find(item => item.version.id === versionId) ?? null;
      },
    }, {
      async read(manifest, entry) {
        const bytes = await artifacts.read(manifest, entry);
        if (revokeOnRead) visible = false;
        return bytes;
      },
    }, async (_scope, versionId) => pinned && versionId === oldId);
    return {
      read: (path: string, versionId = currentId, id = resourceId) => read(scope, id, versionId, path),
      pin: () => { pinned = true; },
      revoke: () => { visible = false; },
      revokeOnRead: () => { revokeOnRead = true; },
      [Symbol.asyncDispose]: () => rm(root, { recursive: true, force: true }),
    };
  } catch (error) {
    await rm(root, { recursive: true, force: true });
    throw error;
  }
}

test("Skill preview decodes original UTF-8 bytes without changing BOM or line endings", async () => {
  await using fixture = await setup();
  expect(await fixture.read("SKILL.md")).toEqual({ path: "SKILL.md", size: raw.byteLength, text: "\uFEFF<script>alert(1)</script>\r\n你好\n" });
});

test("Skill preview permits historical pins only while the publication remains visible", async () => {
  await using fixture = await setup();
  await expect(fixture.read("docs/旧.txt", oldId)).rejects.toMatchObject({ status: 404 });
  fixture.pin();
  expect(await fixture.read("docs/旧.txt", oldId)).toEqual({ path: "docs/旧.txt", size: 3, text: "旧" });
  await expect(fixture.read("docs/旧.txt", oldId, "unrelated-skill")).rejects.toMatchObject({ status: 404 });
  fixture.revoke();
  await expect(fixture.read("docs/旧.txt", oldId)).rejects.toMatchObject({ status: 404 });
  await expect(fixture.read("SKILL.md")).rejects.toMatchObject({ status: 404 });
});

test("Skill preview revalidates publication access after a pending artifact read", async () => {
  await using fixture = await setup();
  fixture.revokeOnRead();
  await expect(fixture.read("SKILL.md")).rejects.toMatchObject({ status: 404 });
});

test("Skill preview refuses traversal and never opens unlisted files", async () => {
  await using fixture = await setup();
  for (const path of ["../SKILL.md", "/SKILL.md", "nested/../SKILL.md", "nested\\SKILL.md", "nul.txt", "nested//SKILL.md", "nul\0.md"])
    await expect(fixture.read(path)).rejects.toMatchObject({ status: 422 });
  await expect(fixture.read("missing.txt")).rejects.toMatchObject({ status: 404 });
});

test("Skill preview treats invalid UTF-8 and embedded NUL as binary", async () => {
  await using fixture = await setup();
  for (const path of ["scripts/raw.bin", "scripts/ascii.bin"])
    expect(await fixture.read(path)).toEqual({ path, size: files.get(path)!.length, text: null, reason: "binary" });
});

test("Skill preview caps original file size at exactly 2 MiB", async () => {
  await using fixture = await setup();
  expect(await fixture.read("large.txt")).toEqual({ path: "large.txt", size: 2 * 1024 * 1024 + 1, text: null, reason: "too-large" });
  const result = await fixture.read("limit.txt");
  expect(result.size).toBe(2 * 1024 * 1024);
  expect(result.text?.length).toBe(2 * 1024 * 1024);
});
