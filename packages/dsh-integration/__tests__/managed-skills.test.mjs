import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installSkill } from "../image/managed.mjs";

const contents = new Map([
  ["SKILL.md", Buffer.from("---\r\nname: original-name\r\ndescription: Original metadata\r\n---\r\n\r\nUse the files.\r\n")],
  ["references/nested/example.md", Buffer.from("---\nname: example\ndescription: A sample\n---\n")],
  ["scripts/tool.bin", Buffer.from([0, 255, 128, 13, 10])],
]);
const manifestFiles = [...contents].map(([path, bytes]) => ({ path, size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") }));
const row = () => ({ id: crypto.randomUUID(), key: "original-name", number: 2, definition: {
  format: 1, name: "original-name", description: "Original metadata", files: manifestFiles,
  totalBytes: manifestFiles.reduce((sum, file) => sum + file.size, 0),
  digest: createHash("sha256").update(JSON.stringify(manifestFiles)).digest("hex"),
} });

test("managed Skills retain original bytes and isolate versions under distinct scan roots", async () => {
  const root = await mkdtemp(join(tmpdir(), "mothership-managed-skill-test-"));
  await mkdir(join(root, "skills"));
  const first = row(), second = row();
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch(request) {
    if (request.headers.get("Authorization") !== "Bearer skill-token") return new Response(null, { status: 403 });
    const url = new URL(request.url);
    if (![`/api/v1/runtime/skills/${first.id}/file`, `/api/v1/runtime/skills/${second.id}/file`].includes(url.pathname)) return new Response(null, { status: 404 });
    return new Response(contents.get(url.searchParams.get("path")));
  } });
  try {
    const a = await installSkill(root, first, server.url, "skill-token");
    const b = await installSkill(root, second, server.url, "skill-token");
    expect(a.name).toBe("original-name");
    expect(a.parentDir).toBe(join(root, "skills", first.id));
    expect(b.parentDir).toBe(join(root, "skills", second.id));
    for (const [file, expected] of contents) expect(await readFile(join(a.parentDir, a.name, file))).toEqual(expected);
    await a.dispose();
    expect(await readdir(join(root, "skills"))).toEqual([second.id]);
    await b.dispose();
  } finally { server.stop(true); await rm(root, { recursive: true, force: true }); }
});

test("managed Skills never expose unsafe paths or incomplete artifact downloads", async () => {
  const root = await mkdtemp(join(tmpdir(), "mothership-managed-skill-test-"));
  await mkdir(join(root, "skills"));
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("tampered") });
  try {
    await expect(installSkill(root, row(), server.url, "skill-token")).rejects.toThrow("digest");
    const unsafe = row();
    unsafe.definition.files = [{ ...manifestFiles[0], path: "../escaped" }];
    await expect(installSkill(root, unsafe, server.url, "skill-token")).rejects.toThrow("path");
    expect(await readdir(root)).toEqual(["skills"]);
    expect(await readdir(join(root, "skills"))).toEqual([]);
  } finally { server.stop(true); await rm(root, { recursive: true, force: true }); }
});

test("managed Skills retain the discovered name and text of previous publications", async () => {
  const root = await mkdtemp(join(tmpdir(), "mothership-managed-skill-test-"));
  await mkdir(join(root, "skills"));
  const version = { id: crypto.randomUUID(), key: "old-guide", number: 3, definition: {
    description: "An existing guide", instructions: "Follow its reference.", files: [{ path: "notes/readme.md", text: "# Original" }],
  } };
  try {
    const installed = await installSkill(root, version);
    expect(installed.name).toBe("enterprise-old-guide-v3");
    expect(await readFile(join(installed.root, "SKILL.md"), "utf8")).toBe(
      '---\nname: enterprise-old-guide-v3\ndescription: "An existing guide"\n---\n\nFollow its reference.\n',
    );
    expect(await readFile(join(installed.root, "notes/readme.md"), "utf8")).toBe("# Original");
    await installed.dispose();
    await installed.dispose();
  } finally { await rm(root, { recursive: true, force: true }); }
});
