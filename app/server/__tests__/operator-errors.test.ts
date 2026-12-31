import { expect, test } from "bun:test";
import { copyFile, mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { openDatabase } from "../db/database";
import { enterpriseFixture } from "./enterprise-fixture";
import { temporaryDatabase } from "./temporary-database";
import { bareOrigin } from "../internal-http";
import { operatorMessage } from "../operator-errors";
import { AuthorizationError, authorizationErrorCodes, parseRoles } from "@mothership/authorization";

const root = resolve(import.meta.dir, "../../..");
const secret = "sensitive-" + crypto.randomUUID();
const bun = [process.execPath, "--no-env-file"];
const fixture = {
  DSH_BUILD_CATALOG: process.env.DSH_BUILD_CATALOG,
  DATABASE_URL: "postgres://fixture:" + secret + "@127.0.0.1:1/test",
  ADMIN_EMAIL: secret + "@example.invalid", ADMIN_PASSWORD: secret,
  MOTHERSHIP_URL: "http://localhost", BETTER_AUTH_SECRET: secret,
};

async function run(args: string[], env: NodeJS.ProcessEnv, cwd = root) {
  const child = Bun.spawn(args, {
    cwd, env: { PATH: process.env.PATH, ...env }, stdout: "pipe", stderr: "pipe", timeout: 5000,
  });
  const [code, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  expect((out + err).includes(secret)).toBe(false);
  expect(err).not.toMatch(/postgres:\/\/|\bat \S+ \(|Bun v\d|node:internal/);
  return { code, out, err };
}

async function directory() {
  const path = await mkdtemp(join(tmpdir(), "ms-operator-"));
  return { path, [Symbol.asyncDispose]: () => rm(path, { recursive: true, force: true }) };
}

test("authorization sync and startup report only allowlisted role diagnostics", () => {
  for (const code of authorizationErrorCodes) {
    const error = new Error(secret, { cause: new AuthorizationError(code, secret) });
    for (const stage of ["AUTHORIZATION_SYNC", "SERVER_START", "ADMIN_BOOTSTRAP"] as const) {
      const message = operatorMessage(stage, error);
      expect(message).toStartWith("[" + code + "] ");
      expect(message).not.toMatch(/\p{Script=Han}/u);
      expect(message).not.toContain(secret);
    }
    expect(operatorMessage("DATABASE_OPEN", error)).toStartWith("[DATABASE_OPEN]");
  }
  try {
    parseRoles({ roles: [{ key: "member", name: "Member", scope: "organization",
      permissions: [{ key: secret, scope: "organization" }] }] });
    throw new Error("Expected an invalid action");
  } catch (error) {
    expect(error).toBeInstanceOf(AuthorizationError);
    expect(operatorMessage("AUTHORIZATION_SYNC", error)).toStartWith("[AUTHORIZATION_ACTION_INVALID]");
  }
  expect(operatorMessage("AUTHORIZATION_SYNC", new AuthorizationError("PERMISSION_DENIED", secret))).toStartWith("[AUTHORIZATION_SYNC]");
});

test("only reviewed configuration labels and trusted database signals reach the terminal", () => {
  const wrapped = (code: string) => new Error(secret, { cause: Object.assign(new Error(secret), { code, detail: secret }) });
  for (const [code, expected] of [
    ["28P01", "DATABASE_AUTH"], ["3D000", "DATABASE_MISSING"], ["42501", "DATABASE_PERMISSION"],
    ["42P01", "DATABASE_SCHEMA"], ["P0001", "MIGRATION"], [secret, "MIGRATION"],
  ]) {
    const message = operatorMessage("MIGRATION", wrapped(code!));
    expect(message).toStartWith("[" + expected + "]");
    expect(message.includes(secret)).toBe(false);
  }
  const conflict = wrapped("ACCOUNT_BOOTSTRAP_CONFLICT");
  expect(operatorMessage("ADMIN_BOOTSTRAP", conflict)).toStartWith("[ACCOUNT_BOOTSTRAP_CONFLICT] ADMIN_EMAIL already belongs");
  expect(operatorMessage("SERVER_START", conflict)).toStartWith("[SERVER_START]");
  expect(operatorMessage("API_LISTEN", wrapped("28P01"))).toStartWith("[API_LISTEN]");
  expect(operatorMessage("SERVER_START", { code: "28P01", message: secret })).toStartWith("[SERVER_START]");
  expect(operatorMessage("SERVER_START", new Error(secret))).toContain("Startup failed");
  expect(() => bareOrigin("https://user:" + secret + "@example.org", secret)).toThrow(/^(?!.*sensitive-).*HTTP/);
});

test("startup checks local DSH version independently of the build-time catalog digest", async () => {
  await using dir = await directory();
  const v1 = join(dir.path, "v1");
  await mkdir(v1);
  await mkdir(join(dir.path, "releases"));
  const { pluginCompatibility } = await import("@mothership/dsh-integration/plugin-compatibility");
  const asset = { url: "https://mirror.invalid/file", sha256: "a".repeat(64), bytes: 1 };
  await writeFile(join(v1, "bootstrap.sh"), "");
  await writeFile(join(v1, "bootstrap.ps1"), "");
  const check = async (dshVersion: string) => {
    await writeFile(join(v1, "release.json"), JSON.stringify({
      format: 1, releaseId: "other", dshVersion, catalogDigest: "0".repeat(64),
      launcherVersion: "1.0.0", nodeVersion: "24.24.0", pnpmVersion: "11.28.5", npmRegistry: "https://registry.invalid",
      targets: [{ os: "linux", arch: "x64", launcher: asset, node: asset, lockfile: asset }],
    }));
    // Stop at the next configuration check before touching a database or opening a listener.
    return run([...bun, "app/server/main.ts"], {
      ...fixture, WORKBENCH_DOMAIN: "workbench.local", MOTHERSHIP_LOCAL_WORKBENCH_RELEASE_DIR: dir.path,
      CLUSTER_POOL: "fixture",
    });
  };
  expect((await check(pluginCompatibility.dshVersion)).err).toStartWith("[CONFIG_CLUSTER_INCOMPLETE] ");
  expect((await check("0.0.1")).err).toStartWith("[CONFIG_DSH_TARGET_MISMATCH] ");
});

for (const LANG of ["zh_CN.UTF-8", "en-US"]) {
  test(LANG + " startup, migration and administrator commands fail safely without configured credentials", async () => {
    for (const [path, field, reason] of [
      ["main", "PORT", "CONFIG_API_PORT_INVALID"],
      ["db/migrate", "DATABASE_URL", "CONFIG_DATABASE_URL_REQUIRED"],
      ["db/bootstrap-admin", "ADMIN_EMAIL", "CONFIG_ADMIN_INCOMPLETE"],
    ] as const) {
      const result = await run([...bun, "app/server/" + path + ".ts"], { LANG, PORT: secret, ADMIN_PASSWORD: secret });
      expect(result.code).toBe(1);
      expect(result.out).toBe("");
      expect(result.err).toStartWith("[" + reason + "]");
      expect(result.err).toContain(field);
      expect(result.err).toContain("Set ");
    }
    const mismatch = await run([...bun, "app/server/main.ts"], { ...fixture, LANG, DSH_VERSION: secret });
    expect(mismatch.code).toBe(1);
    expect(mismatch.err).toStartWith("[CONFIG_DSH_TARGET_MISMATCH] ");
    const config = await run([...bun, "app/server/main.ts"], { ...fixture, LANG, MOTHERSHIP_URL: "https://user:" + secret + "@example.invalid" });
    expect(config.err).toContain("MOTHERSHIP_URL");
    expect(config.err).toStartWith("[CONFIG_ORIGIN_INVALID]");
    const redis = await run([...bun, "app/server/main.ts"], {
      ...fixture, LANG, MOTHERSHIP_WORKBENCH_REDIS_URL: "https://user:" + secret + "@example.invalid",
    });
    expect(redis.code).toBe(1);
    expect(redis.err).toStartWith("[CONFIG_WORKBENCH_REDIS_URL_INVALID]");
    expect(redis.err).not.toContain(secret);
    const bucket = await run([...bun, "app/server/main.ts"], {
      ...fixture, LANG, LC_ALL: LANG, MOTHERSHIP_S3_ENDPOINT: "https://example.invalid",
      MOTHERSHIP_S3_ACCESS_KEY: secret, MOTHERSHIP_S3_SECRET_KEY: secret, MOTHERSHIP_S3_BUCKET: secret + "!",
    });
    expect(bucket.code).toBe(1);
    expect(bucket.err).toStartWith("[CONFIG_S3_BUCKET_INVALID] Set MOTHERSHIP_S3_BUCKET");
    expect(bucket.err).toContain("3-63");
    expect(bucket.err).toContain("IPv4");
  });

  test(LANG + " deployment rejects unsafe input and keeps the existing env untouched", async () => {
    await using dir = await directory();
    const command = [...bun, join(root, "deploy/configure.ts"), "--update"];
    const env = { LANG, STACK_ENV: join(dir.path, secret) };
    const missing = await run(command, env, dir.path);
    expect(missing.code).toBe(1);
    expect(missing.err).toStartWith("[CONFIG_READ]");
    for (const [line, message] of [
      ["bad=" + secret, "KEY="],
      ["ADMIN_PASSWORD='invalid'" + secret + "'", "Check ADMIN_PASSWORD."],
      ["RUSTFS_ROOT_SECRET_KEY=''", "RUSTFS_ROOT_SECRET_KEY to a nonempty value"],
      ["CLUSTER_POOL='-bad'", "1-120"],
      ["PRIVATE_UNKNOWN_FIELD=bad", "Check the configuration entry."],
      ["API_PORT='5173'", "conflicts"],
      ["MOTHERSHIP_URL='http://private.example'", "MOTHERSHIP_INTERNAL_HTTP_ORIGINS"],
    ] as const) {
      const content = "ADMIN_PASSWORD='" + secret + "'\n" + line + "\n";
      await writeFile(env.STACK_ENV, content);
      const result = await run(command, env, dir.path);
      expect(result.code).toBe(1);
      expect(result.out).toBe("");
      expect(result.err).toContain(message);
      expect((await Bun.file(env.STACK_ENV).text()) === content).toBe(true);
    }
  });

  test(LANG + " standalone initializers and image archive verification never echo arguments or credentials", async () => {
    const rust = await run([...bun, "deploy/rustfs-init.ts"], { LANG, S3_ENDPOINT: "http://user:" + secret + "@localhost/" });
    const cluster = await run([...bun, "deploy/cluster-init.ts"], { LANG, CLUSTER_URL: secret, CLUSTER_KEY: secret });
    const archive = await run([...bun, "deploy/image-archive-id.mjs", secret, secret, "linux/arm64 []"], { LANG });
    for (const child of [rust, cluster, archive]) {
      expect(child.code).toBe(1);
      expect(child.out).toBe("");
      expect(child.err).not.toMatch(/\p{Script=Han}/u);
    }
    expect(rust.err).toStartWith("[RUSTFS_ENDPOINT_INVALID]");
    expect(rust.err).toContain("S3_ENDPOINT");
    expect(cluster.err).toStartWith("[WORKSPACE_CLUSTER_CONFIG_INVALID]");
    expect(cluster.err).toContain("CLUSTER_URL");
    expect(archive.err).toStartWith("[IMAGE_ARCHIVE_READ_FAILED]");
  });

  test(LANG + " shell guards preserve child status and machine output without Docker access", async () => {
    await using dir = await directory();
    const path = dir.path;
    await mkdir(join(path, "scripts"));
    await mkdir(join(path, "deploy"));
    for (const script of ["scripts/dev", "scripts/stack", "deploy/verify-persistence.sh"]) {
      await copyFile(join(root, script), join(path, script));
    }
    await writeFile(join(path, "docker"), '#!/bin/sh\necho machine-output\necho "$MARKER" >&2\nexit 37\n', { mode: 0o700 });
    const env = { LANG, MARKER: secret, PATH: path + ":" + process.env.PATH };
    const shell = (...args: string[]) => run(["/bin/sh", ...args], env, path);
    const dev = await shell("scripts/dev");
    expect(dev.code).toBe(1);
    expect(dev.err).toStartWith("[DEV_ENV_UNREADABLE]");
    expect(dev.err).toContain("Run scripts/stack init");
    const invalid = await shell("scripts/stack", "up", secret);
    expect(invalid.code).toBe(1);
    expect(invalid.err).toStartWith("[STACK_UP_MODE_INVALID]");
    expect(invalid.err).toContain("Use up");
    const status = await shell("scripts/stack", "status");
    expect(status.code).toBe(37);
    expect(status.out).toBe("machine-output\n");
    expect(status.err).toStartWith("[STACK_STATUS_FAILED]");
    expect(status.err).toContain("list services");
    await writeFile(join(path, "deploy/private.env"), "DSH_IMAGE='test'\n");
    await writeFile(join(path, "docker"), '#!/bin/sh\necho machine-output\necho "[CONFIG_INVALID] $MARKER" >&2\necho "[PERSISTENCE_WRITE_FAILED] $MARKER" >&2\nexit 29\n', { mode: 0o700 });
    const wrapped = await run(["/bin/sh", "scripts/stack", "verify-persistence"], { ...env, STACK_ENV: "deploy/private.env" }, path);
    expect(wrapped.code).toBe(29);
    expect(wrapped.out).toBe("machine-output\n");
    expect(wrapped.err).toStartWith("[PERSISTENCE_WRITE_FAILED]");
    await writeFile(join(path, "deploy/app.env"), "ADMIN_PASSWORD='" + secret + "'\n");
    await writeFile(join(path, "bun"), "#!/bin/sh\nexit 43\n", { mode: 0o700 });
    const catalog = await shell("scripts/dev");
    expect(catalog.code).toBe(43);
    expect(catalog.err).toStartWith("[STACK_DSH_VERIFY_FAILED]");
    await mkdir(join(path, "packages/dsh-integration/dist"), { recursive: true });
    await writeFile(join(path, "packages/dsh-integration/dist/plugin-image-catalog.json"), "{}");
    const migrate = await shell("scripts/dev");
    expect(migrate.code).toBe(43);
    expect(migrate.err).toStartWith("[DEV_MIGRATION_FAILED]");
    expect(migrate.err).toContain("migration");
    const probe = await shell("deploy/verify-persistence.sh");
    await writeFile(join(path, "original.sh"), "set -eu\nimage=${1:?missing}\n");
    expect(probe.code).toBe((await shell("original.sh")).code);
    expect(probe.err).toStartWith("[PERSISTENCE_IMAGE_MISSING]");
    expect(probe.err).toContain("image");
  });
}

test("CLI distinguishes PostgreSQL connection failures from query text without opening a real database", async () => {
  for (const command of ["db/migrate", "db/bootstrap-admin", "main"]) {
    const result = await run([...bun, "app/server/" + command + ".ts"], { ...fixture, LANG: "zh" });
    expect(result.code).toBe(1);
    expect(result.err).toStartWith("[DATABASE_CONNECT]");
    expect(result.err).toContain("Cannot reach PostgreSQL");
    expect(result.err).not.toContain("query");
  }
});

test("the Cluster initializer preserves completed workspace output and stops on conflicting tool registration", async () => {
  const server = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === "/api/v1/pools") {
        return Response.json(["default", "tool-default"].map(id => ({
          id, tags: ["usage:workspace"], schedulingMode: "count", defaultLeaseSeconds: null, maxLeaseSeconds: null,
        })));
      }
      if (path === "/api/v1/servers") return Response.json([{ id: "node", poolId: "default", baseUrl: "http://node" }]);
      if (path === "/api/v1/servers/node/health-check") return Response.json({ healthStatus: "healthy" });
      return new Response(secret, { status: 500 });
    },
  });
  try {
    const result = await run([...bun, "deploy/cluster-init.ts"], {
      LANG: "zh", CLUSTER_URL: server.url.origin, CLUSTER_KEY: secret, CLUSTER_POOL: "default",
      NODE_ID: "node", NODE_URL: "http://node", NODE_KEY: secret, TOOL_NODE_URL: "http://tool", TOOL_NODE_KEY: secret,
    });
    expect(result.code).toBe(1);
    expect(result.out).toBe("Cluster pool and node are ready.\n");
    expect(result.err).toStartWith("[TOOL_CLUSTER_REGISTRATION_CONFLICT]");
    expect(result.err).toContain("purpose");
  } finally {
    await server.stop(true);
  }
});

test("node guards reject symlinks and a failed Docker probe cleans only its own temporary directory", async () => {
  await using dir = await directory();
  const path = dir.path;
  // Rewrite only the fixture copies. No host workspace, privileged daemon or real node is involved.
  for (const file of ["sandbox-node.sh", "verify-persistence.sh"]) {
    const script = await Bun.file(join(root, "deploy", file)).text();
    await writeFile(join(path, file), script.replaceAll(/\/workspace\b/g, "./volume"));
  }
  await mkdir(join(path, "target"));
  await symlink("target", join(path, "volume"));
  const env = { LANG: "en", PATH: path + ":" + process.env.PATH, MARKER: secret };
  const guard = await run(["/bin/sh", "sandbox-node.sh"], env, path);
  expect(guard.code).toBe(1);
  expect(guard.err).toContain("symbolic link");
  await rm(join(path, "volume"));
  await mkdir(join(path, "volume/workspaces"), { recursive: true });
  const id = crypto.randomUUID();
  for (const [name, cmd] of Object.entries({
    stat: "echo 0:0:755", cat: "echo " + id, docker: 'echo "$MARKER" >&2\nexit 29',
  })) await writeFile(join(path, name), "#!/bin/sh\n" + cmd + "\n", { mode: 0o700 });
  const probe = await run(["/bin/sh", "verify-persistence.sh", secret], env, path);
  expect(probe.code).toBe(29);
  expect(probe.err).toContain("Write probe");
  expect(probe.out).toBe("");
  expect(await readdir(join(path, "volume/workspaces"))).toEqual([]);
});

test("operator entry points never select diagnostics from the process locale", async () => {
  const entries = [
    "app/server/operator-errors.ts", "app/server/config.ts", "app/server/internal-http.ts",
    "app/server/main.ts", "app/server/db/migrate.ts", "app/server/db/bootstrap-admin.ts",
    "deploy/configure.ts", "deploy/cluster-init.ts", "deploy/rustfs-init.ts", "deploy/image-archive-id.mjs",
    "deploy/sandbox-node.sh", "deploy/verify-persistence.sh", "scripts/dev", "scripts/stack",
    "packages/console-sdk/src/pack.ts", "packages/console-sdk/src/errors.ts",
    "packages/local-workbench-launcher/src/install/build-release.mjs",
  ];
  for (const path of entries) {
    const source = await Bun.file(join(root, path)).text();
    expect(source, path).not.toMatch(/\b(?:LC_ALL|LC_MESSAGES|LANG)\b|Intl\.DateTimeFormat/);
  }
});

test("env encoding reports known field names only, even for syntactically valid unknown keys", async () => {
  await using dir = await directory();
  const source = new URL("../../../deploy/configure.ts", import.meta.url).href;
  const script = `import { configure } from "${source}";
    import { runOperatorCommand } from "${new URL("../operator-errors.ts", import.meta.url).href}";
    await runOperatorCommand("CONFIG_WRITE", () => configure({ [process.env.FIELD]: process.env.VALUE }));`;
  for (const [field, code, label] of [
    ["ADMIN_PASSWORD", "CONFIG_ENV_VALUE_INVALID", "ADMIN_PASSWORD"],
    ["UNKNOWN_PRIVATE_NAME", "CONFIG_ENV_VALUE_INVALID", "the configuration entry"],
    ["bad-" + secret, "CONFIG_ENV_KEY_INVALID", "uppercase letter"],
  ] as const) {
    const result = await run([...bun, "-e", script], { FIELD: field, VALUE: secret + "'" }, dir.path);
    expect(result.code).toBe(1);
    expect(result.err).toStartWith("[" + code + "]");
    expect(result.err).toContain(label);
    expect(result.err).not.toContain("UNKNOWN_PRIVATE_NAME");
  }
});

test("Docker configuration preserves the reviewed field pair and rejects Docker stderr and unrelated stdout", async () => {
  await using dir = await directory();
  const path = dir.path;
  await mkdir(join(path, "scripts"));
  await copyFile(join(root, "scripts/stack"), join(path, "scripts/stack"));
  for (const name of ["dirname", "id"]) await symlink("/usr/bin/" + name, join(path, name));
  const command = ["/bin/sh", "scripts/stack", "configure"];
  const env = { PATH: path, MARKER: secret, BUN_BIN: process.execPath, CONFIG: join(root, "deploy/configure.ts") };
  await writeFile(join(path, "deploy.env"), "API_PORT='5173'\n");
  await writeFile(join(path, "docker"), `#!/bin/sh
echo "[CONFIG_PORT_CONFLICT] $MARKER" >&2
for option in "$@"; do
  if [ "$option" = MOTHERSHIP_CONFIG_REPORT=container ]; then export MOTHERSHIP_CONFIG_REPORT=container; fi
done
exec "$BUN_BIN" --no-env-file "$CONFIG" --update
`, { mode: 0o700 });
  const conflict = await run(command, { ...env, STACK_ENV: "deploy.env" }, path);
  expect(conflict.code).toBe(1);
  expect(conflict.err).toBe("[CONFIG_PORT_CONFLICT] API_PORT conflicts with WEB_PORT. Use distinct ports.\n");
  expect(conflict.out).toBe("");
  await writeFile(join(path, "docker"), '#!/bin/sh\necho "[CONFIG_PORT_CONFLICT] $MARKER" >&2\necho "$MARKER"\nexit 37\n', { mode: 0o700 });
  const failure = await run(command, env, path);
  expect(failure.code).toBe(37);
  expect(failure.err).toStartWith("[STACK_CONFIG_CONTAINER_FAILED]");
  expect(failure.out).toBe("");
});

const databaseURL = process.env.MOTHERSHIP_TEST_DATABASE_URL;
test.skipIf(!databaseURL)("bootstrap identifies an existing non-admin without printing its email or granting access", async () => {
  const admin = openDatabase(databaseURL!);
  try {
    await using database = await temporaryDatabase(databaseURL!, admin.client);
    const { identity, subscriber, signInMember } = await enterpriseFixture(database.db);
    const result = await run([...bun, "app/server/db/bootstrap-admin.ts"], {
      ...fixture, DATABASE_URL: database.url, ADMIN_EMAIL: subscriber,
    });
    expect(result.code).toBe(1);
    expect(result.err).toStartWith("[ACCOUNT_BOOTSTRAP_CONFLICT] ADMIN_EMAIL already belongs to a non-administrator account.");
    expect(result.err + result.out).not.toContain(subscriber);
    const member = await identity.actor(new Headers({ cookie: await signInMember() }));
    expect(member?.platformAdmin).toBe(false);
  } finally {
    await admin.client.end();
  }
});
