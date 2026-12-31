import { expect, test } from "bun:test";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { openDatabase } from "../db/database";
import { temporaryDatabase } from "./temporary-database";
import { storageConfig } from "../config";

const configurePath = fileURLToPath(new URL("../../../deploy/configure.ts", import.meta.url));
const mainPath = fileURLToPath(new URL("../main.ts", import.meta.url));
const repo = fileURLToPath(new URL("../../../", import.meta.url));
const stackEnv = "deploy/private/compose.env";
const literalAccessKey = "fixture-$PORT-access";
const literalSecretKey = "fixture-${PORT}-\\$PORT-\\secret";
const settings = {
  MOTHERSHIP_S3_ENDPOINT: "http://127.0.0.1:19000",
  MOTHERSHIP_S3_ACCESS_KEY: "fixture-app-key",
  MOTHERSHIP_S3_SECRET_KEY: "fixture-app-secret",
};
const serverEnv = {
  DSH_BUILD_CATALOG: process.env.DSH_BUILD_CATALOG,
  HOST: "127.0.0.1",
  DATABASE_URL: "postgres://fixture:fixture@127.0.0.1:1/fixture",
  BETTER_AUTH_SECRET: "test-fixture-does-not-use-authentication",
};

/** Runs each configure case outside the repository and with a fixture-owned env path. */
async function withDeployment(run: (directory: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), "mothership-storage-config-"));
  try {
    await run(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function configure(directory: string, ...args: string[]) {
  const child = Bun.spawn([process.execPath, "--no-env-file", configurePath, ...args], {
    cwd: directory, env: { STACK_ENV: stackEnv }, stdout: "pipe", stderr: "pipe",
  });
  const [code, stdout, stderr] = await Promise.all([
    child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
  ]);
  return { code, output: stdout + stderr };
}

async function envValues(path: string) {
  const contents = await Bun.file(path).text();
  return Object.fromEntries(Array.from(contents.matchAll(/^([A-Z][A-Z0-9_]*)='([^']*)'$/gm),
    ([, key, value]) => [key!, value!]));
}

async function configureLiteralCredentials(directory: string) {
  expect((await configure(directory)).code).toBe(0);
  const path = join(directory, stackEnv);
  await writeFile(path, (await Bun.file(path).text()) + `S3_ACCESS_KEY='${literalAccessKey}'\nS3_SECRET_KEY='${literalSecretKey}'\n`);
  expect((await configure(directory, "--update")).code).toBe(0);
}

test("source startup gives Bun the generated S3 credentials as literal values", async () => {
  await withDeployment(async directory => {
    await configureLiteralCredentials(directory);
    await Promise.all(["scripts", "bin", "app/server"].map(path => mkdir(join(directory, path), { recursive: true })));
    const dev = join(directory, "scripts/dev");
    await copyFile(join(repo, "scripts/dev"), dev);
    // Keep the source launch and Bun env loading. The other dev commands would start unrelated services.
    await writeFile(join(directory, "bin/bun"), `#!/bin/sh
if [ "\${3:-}" = app/server/main.ts ]; then
  exec "$FIXTURE_BUN" "$1" "$3"
fi
`, { mode: 0o700 });
    await writeFile(join(directory, "app/server/main.ts"), `console.log(JSON.stringify([process.env.MOTHERSHIP_S3_ACCESS_KEY, process.env.MOTHERSHIP_S3_SECRET_KEY]));\n`);
    const readCredentials = async () => {
      const child = Bun.spawn(["/bin/sh", dev], {
        cwd: directory, env: { PATH: `${join(directory, "bin")}:${process.env.PATH}`, FIXTURE_BUN: process.execPath },
        stdout: "pipe", stderr: "pipe",
      });
      const [code, stdout] = await Promise.all([child.exited, new Response(child.stdout).text()]);
      expect(code).toBe(0);
      return JSON.parse(stdout);
    };
    expect(await readCredentials()).toEqual([literalAccessKey, literalSecretKey]);

    const appEnv = join(directory, "deploy/app.env");
    const legacyConfig = (await Bun.file(appEnv).text()).replace(/^MOTHERSHIP_S3_.*\n/gm, "");
    await writeFile(appEnv, legacyConfig);
    expect(await readCredentials()).toEqual([null, null]);
  });
});

const composeAvailable = Bun.which("docker") && Bun.spawnSync(["docker", "compose", "version"], {
  stdout: "ignore", stderr: "ignore",
}).exitCode === 0;

test.skipIf(!composeAvailable)("Compose reads the same literal S3 credentials for the initializer and application", async () => {
  await withDeployment(async directory => {
    await configureLiteralCredentials(directory);
    await Promise.all(["compose.yaml", "compose.dependencies.yaml"].map(file => copyFile(join(repo, file), join(directory, file))));
    const result = Bun.spawnSync(["docker", "compose", "--env-file", stackEnv, "-f", "compose.yaml", "config", "--format", "json"], {
      cwd: directory, env: { PATH: process.env.PATH }, stdout: "pipe", stderr: "pipe",
    });
    expect(result.exitCode).toBe(0);
    const { services } = JSON.parse(result.stdout.toString());
    const redis = services["workbench-redis"];
    expect(redis.ports[0].host_ip).toBe("127.0.0.1");
    expect(services.mothership.depends_on["workbench-redis"].condition).toBe("service_healthy");
    const endpoint = new URL(services.mothership.environment.MOTHERSHIP_WORKBENCH_REDIS_URL);
    expect(endpoint.host).toBe("workbench-redis:6379");
    expect(endpoint.password === redis.environment.REDIS_PASSWORD).toBe(true);
    // Config escapes dollar signs to preserve their literal value if the model is loaded again.
    const literal = (value: string) => value.replaceAll("$$", "$");
    expect(literal(services["rustfs-init"].environment.S3_ACCESS_KEY)).toBe(literalAccessKey);
    expect(literal(services["rustfs-init"].environment.S3_SECRET_KEY)).toBe(literalSecretKey);
    expect(literal(services.mothership.environment.MOTHERSHIP_S3_ACCESS_KEY)).toBe(literalAccessKey);
    expect(literal(services.mothership.environment.MOTHERSHIP_S3_SECRET_KEY)).toBe(literalSecretKey);
  });
});

test("S3 is optional and uses stable bucket, region and path-style defaults", () => {
  expect(storageConfig({})).toBeNull();
  expect(storageConfig(settings)).toEqual({
    endpoint: new URL("http://127.0.0.1:19000"), region: "us-east-1", bucket: "mothership",
    accessKey: settings.MOTHERSHIP_S3_ACCESS_KEY, secretKey: settings.MOTHERSHIP_S3_SECRET_KEY, forcePathStyle: true,
  });
});

test.each([
  "MOTHERSHIP_S3_ENDPOINT", "MOTHERSHIP_S3_ACCESS_KEY", "MOTHERSHIP_S3_SECRET_KEY",
  "MOTHERSHIP_S3_BUCKET", "MOTHERSHIP_S3_REGION", "MOTHERSHIP_S3_FORCE_PATH_STYLE",
])("an incomplete S3 configuration is rejected when %s alone is present", (key) => {
  expect(() => storageConfig({ [key]: "fixture-value" })).toThrow("MOTHERSHIP_S3_");
});

test.each([
  "http://username:fixture-secret@localhost", "http://@localhost", "https://localhost?key=fixture-secret",
  "https://localhost?", "https://localhost/#fixture-secret", "https://localhost/#", "s3://localhost", "fixture-secret",
])("invalid S3 endpoint produces a field-only error (%#)", (endpoint) => {
  expect(() => storageConfig({ ...settings, MOTHERSHIP_S3_ENDPOINT: endpoint })).toThrow("Invalid MOTHERSHIP_S3_ENDPOINT");
  try {
    storageConfig({ ...settings, MOTHERSHIP_S3_ENDPOINT: endpoint });
  } catch (error) {
    expect(String(error)).not.toContain(endpoint);
  }
});

test("the configured S3 bucket, region and explicit path-style mode are respected", () => {
  expect(storageConfig({ ...settings, MOTHERSHIP_S3_BUCKET: "fixture-plugins", MOTHERSHIP_S3_REGION: "eu-west-2",
    MOTHERSHIP_S3_FORCE_PATH_STYLE: "false" })).toMatchObject({ bucket: "fixture-plugins", region: "eu-west-2", forcePathStyle: false });
  expect(storageConfig({ ...settings, MOTHERSHIP_S3_FORCE_PATH_STYLE: "true" })?.forcePathStyle).toBe(true);
  for (const value of ["", "1", "yes", "TRUE", "false "]) {
    expect(() => storageConfig({ ...settings, MOTHERSHIP_S3_FORCE_PATH_STYLE: value })).toThrow("MOTHERSHIP_S3_FORCE_PATH_STYLE");
  }
});

test("configure generates and preserves distinct credentials and derives the source endpoint", async () => {
  await withDeployment(async (directory) => {
    const composePath = join(directory, stackEnv);
    const appPath = join(directory, "deploy/app.env");
    expect((await configure(directory)).code).toBe(0);
    const initial = await envValues(composePath);
    expect(initial.WORKBENCH_REDIS_PASSWORD?.length).toBe(64);
    const redis = new URL((await envValues(appPath)).MOTHERSHIP_WORKBENCH_REDIS_URL!);
    expect(redis.host).toBe("127.0.0.1:16379");
    expect(redis.password === initial.WORKBENCH_REDIS_PASSWORD).toBe(true);
    const credentials = ["RUSTFS_ROOT_ACCESS_KEY", "RUSTFS_ROOT_SECRET_KEY", "S3_ACCESS_KEY", "S3_SECRET_KEY"];
    expect(credentials.every(key => !!initial[key])).toBe(true);
    expect(new Set(credentials.map(key => initial[key])).size).toBe(4);
    expect((await envValues(appPath)).MOTHERSHIP_S3_ENDPOINT).toBe("http://127.0.0.1:19000");

    const edited = (await Bun.file(composePath).text())
      .replace("RUSTFS_PORT='19000'", "RUSTFS_PORT='29100'")
      .replace("S3_REGION='us-east-1'", "S3_REGION='eu-west-2'")
      .replace("S3_BUCKET='mothership'", "S3_BUCKET='fixture-plugins'");
    await writeFile(composePath, edited);
    expect((await configure(directory, "--update")).code).toBe(0);
    const updated = await envValues(composePath);
    expect(updated.WORKBENCH_REDIS_PASSWORD === initial.WORKBENCH_REDIS_PASSWORD).toBe(true);
    for (const key of credentials) expect(updated[key] === initial[key]).toBe(true);

    const app = await envValues(appPath);
    expect(storageConfig(app)).toMatchObject({ endpoint: new URL("http://127.0.0.1:29100"),
      region: "eu-west-2", bucket: "fixture-plugins", forcePathStyle: true });
    expect(app.MOTHERSHIP_S3_ACCESS_KEY === initial.S3_ACCESS_KEY).toBe(true);
    expect(app.MOTHERSHIP_S3_SECRET_KEY === initial.S3_SECRET_KEY).toBe(true);
    expect(app).not.toHaveProperty("RUSTFS_ROOT_ACCESS_KEY");
    expect(app).not.toHaveProperty("RUSTFS_ROOT_SECRET_KEY");
    expect(Object.values(app).includes(initial.RUSTFS_ROOT_ACCESS_KEY!)).toBe(false);
    expect(Object.values(app).includes(initial.RUSTFS_ROOT_SECRET_KEY!)).toBe(false);
  });
});

test.each([
  ["RUSTFS_PORT='0'", "RUSTFS_PORT"],
  ["RUSTFS_PORT='3000'", "API_PORT"],
  ["RUSTFS_PORT='19001'", "RUSTFS_CONSOLE_PORT"],
  ["RUSTFS_CONSOLE_PORT='19230'", "SANDBOX_PORT_MIN"],
  ["RUSTFS_PORT='19450'", "TOOL_SANDBOX_PORT_MIN"],
  ["RUSTFS_DATA_VOLUME='mothership-postgres'", "RUSTFS_DATA_VOLUME"],
  ["RUSTFS_DATA_VOLUME='mothership-skills'", "RUSTFS_DATA_VOLUME"],
  ["POSTGRES_VOLUME='mothership_rustfs'", "RUSTFS_DATA_VOLUME"],
  ["RUSTFS_ROOT_SECRET_KEY='shared-fixture-secret'\nS3_SECRET_KEY='shared-fixture-secret'", "S3_SECRET_KEY"],
])("configure rejects conflicting or invalid storage settings (%#)", async (lines, field) => {
  await withDeployment(async (directory) => {
    expect((await configure(directory)).code).toBe(0);
    const path = join(directory, stackEnv);
    await writeFile(path, (await Bun.file(path).text()) + lines + "\n");
    const result = await configure(directory, "--update");
    expect(result.code).toBe(1);
    expect(result.output).toContain(field);
    expect(result.output).not.toContain("shared-fixture-secret");
  });
});

test("application startup rejects incomplete S3 settings without exposing credentials", async () => {
  const reservation = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  try {
    await withDeployment(async (directory) => {
      const child = Bun.spawn([process.execPath, "--no-env-file", mainPath], {
        cwd: directory, env: { ...serverEnv, PORT: String(reservation.port), MOTHERSHIP_URL: reservation.url.href,
          MOTHERSHIP_S3_SECRET_KEY: settings.MOTHERSHIP_S3_SECRET_KEY }, stdout: "ignore", stderr: "pipe",
      });
      const [code, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
      expect(code).toBe(1);
      expect(stderr).toContain("MOTHERSHIP_S3_ENDPOINT");
      expect(stderr).not.toContain(settings.MOTHERSHIP_S3_SECRET_KEY);
    });
  } finally {
    await reservation.stop();
  }
});

const testURL = process.env.MOTHERSHIP_TEST_DATABASE_URL;
test.skipIf(!testURL)("the running application keeps S3 settings out of the browser-visible health status", async () => {
  const reservation = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const port = reservation.port!;
  await reservation.stop();
  const { client } = openDatabase(testURL!);
  await using cleanup = { [Symbol.asyncDispose]: () => client.end() };
  await using isolated = await temporaryDatabase(testURL!, client);
  await withDeployment(async (directory) => {
    const child = Bun.spawn([process.execPath, "--no-env-file", mainPath], {
      cwd: directory,
      env: { ...settings, ...serverEnv, DATABASE_URL: isolated.url, PORT: String(port), MOTHERSHIP_URL: `http://127.0.0.1:${port}`,
        MOTHERSHIP_VERSION: "1.2.3", MOTHERSHIP_GIT_REVISION: "7eb592468ac221835fb812c4dfa3fcbf955d6282" },
      stdout: "ignore", stderr: "pipe",
    });
    const stderr = new Response(child.stderr).text();
    try {
      const deadline = Date.now() + 5_000;
      let response: Response | undefined;
      while (!response && child.exitCode === null && Date.now() < deadline) {
        response = await fetch(`http://127.0.0.1:${port}/health`).catch(() => undefined);
        if (!response) await Bun.sleep(25);
      }
      if (!response) throw new Error("Fixture application did not start with S3 settings");
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ status: "ok", version: "1.2.3", gitRevision: "7eb592468ac221835fb812c4dfa3fcbf955d6282" });
    } finally {
      child.kill("SIGTERM");
      const timeout = setTimeout(() => child.kill("SIGKILL"), 1_000);
      try {
        expect(await child.exited).toBe(0);
        expect(await stderr).not.toContain(settings.MOTHERSHIP_S3_SECRET_KEY);
      } finally {
        clearTimeout(timeout);
      }
    }
  });
}, 7_000);
