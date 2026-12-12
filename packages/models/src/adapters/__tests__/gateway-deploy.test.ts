import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

test("deployment config provisions isolated database and encryption secrets while preserving existing settings", async () => {
  const directory = await mkdtemp(resolve(tmpdir(), "mothership-gateway-config-"));
  const script = resolve(import.meta.dir, "../../../../../deploy/configure.ts");
  const stackEnv = resolve(directory, "deploy/private/compose.env");
  const readEnv = async (path: string) => Object.fromEntries((await Bun.file(resolve(directory, path)).text()).trim().split("\n").map((line) => {
    const parts = /^([^=]+)='(.*)'$/.exec(line)!;
    return [parts[1]!, parts[2]!];
  }));
  const update = () => Bun.spawnSync([process.execPath, script, "--update"], { cwd: directory, env: { ...process.env, STACK_ENV: stackEnv } });
  try {
    await mkdir(resolve(directory, "deploy/private"), { recursive: true });
    await Bun.write(stackEnv, "POSTGRES_PASSWORD='existing_database'\nMODEL_ALIAS='legacy/assistant'\nNODE_PORT='29229'\n");
    expect(update().exitCode).toBe(0);
    const first = await readEnv("deploy/private/compose.env");
    const app = await readEnv("deploy/app.env");
    expect(first.LITELLM_DB_PASSWORD).toMatch(/^[A-Za-z0-9_-]{32,}$/);
    expect(first.LITELLM_DB_PASSWORD).not.toBe(first.POSTGRES_PASSWORD);
    expect(first.LITELLM_SALT_KEY).toMatch(/^[A-Za-z0-9_-]{32,}$/);
    expect(first.LITELLM_SALT_KEY).not.toBe(first.LITELLM_API_KEY);
    expect(first.NODE_PORT).toBe("29229");
    expect(first.MODEL_ALIAS).toBe("legacy/assistant");
    expect(app.LITELLM_MODELS).toBeUndefined();
    expect(app.LITELLM_DB_PASSWORD).toBeUndefined();
    expect(app.LITELLM_SALT_KEY).toBeUndefined();
    expect(update().exitCode).toBe(0);
    const updated = await readEnv("deploy/private/compose.env");
    expect(updated).toEqual(first);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
