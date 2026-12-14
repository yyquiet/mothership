import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "bun:test";
import { createReleaseStore } from "../image/cloud-release-install.mjs";

const directories: string[] = [];
const origin = "http://sandbox-platform.test";
const version = "0.2.2-rc.5";
const entry = { id: "mothership-appearance", path: "appearance/host.mjs", when: "appearance", config: "consoleOrigin" };
const managed = { format: 1, bootstrapApi: 1, dshVersion: version, entries: [entry], disabledNativeIds: [] };

function file(name: string, body: string): Buffer {
  const header = Buffer.alloc(512);
  const content = Buffer.from(body);
  header.write(name, 0, 100);
  header.write("0000644\0", 100);
  header.write("0000000\0", 108);
  header.write("0000000\0", 116);
  header.write(content.length.toString(8).padStart(11, "0") + "\0", 124);
  header.write("00000000000\0", 136);
  header.write("        ", 148);
  header.write("0", 156);
  header.write("ustar\x00" + "00", 257);
  const sum = header.reduce((a, b) => a + b, 0);
  header.write(sum.toString(8).padStart(6, "0") + "\0 ", 148);
  return Buffer.concat([header, content, Buffer.alloc((512 - content.length % 512) % 512)]);
}

async function setup(name = entry.path, tail = Buffer.alloc(1024)) {
  const root = await mkdtemp(join(tmpdir(), "cloud-release-test-"));
  directories.push(root);
  const data = Bun.gzipSync(Buffer.concat([
    file("managed.json", JSON.stringify(managed)),
    file("relay.mjs", "export {}"),
    file(name, "export const name = 'test';"),
    tail,
  ]));
  const release = {
    format: 1, bootstrapApi: 1, dshVersion: version,
    sha256: createHash("sha256").update(data).digest("hex"),
    bytes: data.byteLength,
  };
  let downloads = 0;
  const store = await createReleaseStore({
    root, origin, dshVersion: version, instanceId: crypto.randomUUID(), key: "test",
    download: async (url: URL, init: RequestInit) => {
      expect(new Headers(init.headers).get("authorization")).toStartWith("Mothership ");
      downloads++;
      expect(url.toString()).toBe(origin + "/downloads/cloud-dsh/v1/bundles/" + release.sha256);
      return new Response(data);
    },
  });
  return { root, release, store, downloads: () => downloads };
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

test("verified runtimes are selected atomically and used without downloading again", async () => {
  const { root, release, store, downloads } = await setup();
  expect(await store.read()).toBeNull();
  expect(await store.prepare(release)).toEqual(managed);
  expect(await store.read()).toBeNull();
  const state = { selectedSha256: release.sha256, previousSha256: null };
  await store.save(state);
  expect(await store.read()).toEqual(state);
  expect(await store.local(release.sha256)).toEqual(managed);
  expect(await readFile(join(root, release.sha256, entry.path), "utf8")).toContain("export");
  expect(await store.prepare(release)).toEqual(managed);
  expect(downloads()).toBe(1);
});

test("rejects path traversal and trailing archive data before selection", async () => {
  for (const fixture of [await setup("../host.mjs"), await setup(entry.path, Buffer.alloc(1025, 1))]) {
    await expect(fixture.store.prepare(fixture.release)).rejects.toMatchObject({ code: "INTEGRITY_FAILED" });
    expect(await fixture.store.read()).toBeNull();
  }
});
