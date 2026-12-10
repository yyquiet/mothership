import { expect, test } from "bun:test";
import { mkdtemp, mkdir, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { runDsh } from "../supervisor/dsh.mjs";

test("native readiness waits for loopback token exchange and each instance has separate data", async () => {
  const root = await mkdtemp(join(tmpdir(), "mothership-dsh-supervisor-"));
  const a = join(root, "instance a");
  const b = join(root, "实例 b");
  const project = join(root, "项目 test");
  await mkdir(project);
  const entry = fileURLToPath(new URL("./native-fixture.mjs", import.meta.url));
  const first = runDsh({ path: a, projectDirectory: project, entry });
  const second = runDsh({ path: b, projectDirectory: project, entry });
  try {
    await Promise.all([first.start(), second.start()]);
    expect(first.state()).toBe("ready");
    expect(second.state()).toBe("ready");
    expect(first.target().origin).not.toBe(second.target().origin);
    for (const [instance, expected] of [[first, a], [second, b]]) {
      const { origin, cookie } = instance.target();
      expect(await fetch(origin + "/whoami", { headers: { cookie } }).then(result => result.json()))
        .toEqual({ home: join(expected, "home"), agents: join(expected, "agents"), project: await realpath(project) });
    }
  } finally {
    await Promise.all([first.stop(), second.stop()]);
    await rm(root, { recursive: true, force: true });
  }
});

test("a native web session renews without restarting its DSH listener", async () => {
  const directory = await mkdtemp(join(tmpdir(), "mothership-dsh-cookie-"));
  const entry = fileURLToPath(new URL("./native-fixture.mjs", import.meta.url));
  const dsh = runDsh({ path: directory, projectDirectory: directory, entry,
    environment: { MOTHERSHIP_TEST_DSH_COOKIE_SECONDS: "1" } });
  try {
    await dsh.start();
    const initial = dsh.target();
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline && dsh.target()?.cookie === initial.cookie) await Bun.sleep(25);
    expect(dsh.target()?.cookie).not.toBe(initial.cookie);
    expect(dsh.target().origin).toBe(initial.origin);
    expect((await fetch(initial.origin + "/whoami", { headers: { cookie: dsh.target().cookie } })).status).toBe(200);
  } finally {
    await dsh.stop();
    await rm(directory, { recursive: true, force: true });
  }
});
