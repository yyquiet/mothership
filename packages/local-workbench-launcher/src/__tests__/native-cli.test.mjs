import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nativeCli } from "../supervisor/native-cli.mjs";

test("native CLI follows a moved package entry but rejects traversal, missing declarations and version drift", async () => {
  const dir = await mkdtemp(join(tmpdir(), "dsh-bin-"));
  const write = dsh => writeFile(join(dir, "package.json"),
    JSON.stringify({ name: "@deepseek-ai/dsh", version: "1.0.0", bin: { dsh } }));
  try {
    await write("./dist/cli.mjs");
    expect(await nativeCli(dir, "1.0.0")).toBe(join(dir, "dist/cli.mjs"));
    await expect(nativeCli(dir, "1.1.0")).rejects.toThrow();
    for (const name of [undefined, "/outside.mjs", "../outside.mjs", "a\\..\\other.mjs"]) {
      await write(name);
      await expect(nativeCli(dir, "1.0.0")).rejects.toThrow();
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});
