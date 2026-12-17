import { expect, test } from "bun:test";
import { copyFile, mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { bareOrigin } from "../internal-http";
import { operatorMessage } from "../operator-errors";
import { AuthorizationError, authorizationErrorCodes, parseRoles } from "@mothership/authorization";

const root = resolve(import.meta.dir, "../../..");
const secret = "sensitive-" + crypto.randomUUID();
const bun = [process.execPath, "--no-env-file"];
const fixture = {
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

test("authorization sync and startup report only localized, allowlisted role diagnostics", () => {
  for (const code of authorizationErrorCodes) {
    const error = new Error(secret, { cause: new AuthorizationError(code, secret) });
    for (const stage of ["AUTHORIZATION_SYNC", "SERVER_START", "ADMIN_BOOTSTRAP"] as const) {
      const zh = operatorMessage(stage, error, { LANG: "zh_CN" });
      const en = operatorMessage(stage, error, { LANG: "en_US" });
      expect(zh).toStartWith("[" + code + "] ");
      expect(en).toStartWith("[" + code + "] ");
      expect(zh).toMatch(/\p{Script=Han}/u);
      expect(en).not.toMatch(/\p{Script=Han}/u);
      expect(zh + en).not.toContain(secret);
    }
    expect(operatorMessage("DATABASE_OPEN", error)).toStartWith("[DATABASE_OPEN]");
  }
  try {
    parseRoles({ roles: [{ key: "member", name: "Member", scope: "organization",
      permissions: [{ key: secret, scope: "organization" }] }] });
    throw new Error("Expected an invalid action");
  } catch (error) {
    expect(error).toBeInstanceOf(AuthorizationError);
    expect(operatorMessage("AUTHORIZATION_SYNC", error, { LANG: "en" })).toStartWith("[AUTHORIZATION_ACTION_INVALID]");
  }
  expect(operatorMessage("AUTHORIZATION_SYNC", new AuthorizationError("PERMISSION_DENIED", secret))).toStartWith("[AUTHORIZATION_SYNC]");
});

test("only reviewed configuration labels and trusted database signals reach the terminal", () => {
  const wrapped = (code: string) => new Error(secret, { cause: Object.assign(new Error(secret), { code, detail: secret }) });
  for (const [code, expected] of [
    ["28P01", "DATABASE_AUTH"], ["3D000", "DATABASE_MISSING"], ["42501", "DATABASE_PERMISSION"],
    ["42P01", "DATABASE_SCHEMA"], ["P0001", "MIGRATION_BLOCKED"], [secret, "MIGRATION"],
  ]) {
    const message = operatorMessage("MIGRATION", wrapped(code!), { LANG: "en" });
    expect(message).toStartWith("[" + expected + "]");
    expect(message.includes(secret)).toBe(false);
  }
  expect(operatorMessage("API_LISTEN", wrapped("28P01"), { LANG: "zh" })).toContain("监听");
  expect(operatorMessage("SERVER_START", { code: "28P01", message: secret }, { LANG: "fr" })).toContain("启动失败");
  expect(operatorMessage("SERVER_START", new Error(secret), { LANG: "zh", LC_MESSAGES: "en_GB" })).toContain("Startup failed");
  expect(operatorMessage("SERVER_START", new Error(secret), { LANG: "en", LC_ALL: "zh_CN" })).toContain("启动失败");
  expect(() => bareOrigin("https://user:" + secret + "@example.org", secret)).toThrow(/^(?!.*sensitive-).*HTTP/);
});

for (const [LANG, zh] of [["zh_CN.UTF-8", true], ["en-US", false]] as const) {
  test(LANG + " startup, migration and administrator commands fail safely without configured credentials", async () => {
    for (const [path, field] of [["main", "PORT"], ["db/migrate", "DATABASE_URL"], ["db/bootstrap-admin", "ADMIN_EMAIL"]]) {
      const result = await run([...bun, "app/server/" + path + ".ts"], { LANG, PORT: secret, ADMIN_PASSWORD: secret });
      expect(result.code).toBe(1);
      expect(result.out).toBe("");
      expect(result.err).toStartWith("[CONFIG_INVALID]");
      expect(result.err).toContain(field!);
      expect(result.err).toContain(zh ? "请" : "Set ");
    }
    const config = await run([...bun, "app/server/main.ts"], { ...fixture, LANG, MOTHERSHIP_URL: "https://user:" + secret + "@example.invalid" });
    expect(config.err).toContain("MOTHERSHIP_URL");
    expect(config.err).toContain(zh ? "协议" : "scheme");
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
      ["API_PORT='5173'", zh ? "冲突" : "conflicts"],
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
      expect(/\p{Script=Han}/u.test(child.err)).toBe(zh);
    }
    expect(rust.err).toContain("S3_ENDPOINT");
    expect(cluster.err).toContain("CLUSTER_URL");
    expect(archive.err).toStartWith("[IMAGE_ARCHIVE]");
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
    expect(dev.err).toContain(zh ? "请先运行" : "Run scripts/stack init");
    const invalid = await shell("scripts/stack", "up", secret);
    expect(invalid.code).toBe(1);
    expect(invalid.err).toContain(zh ? "请使用" : "Use up");
    const status = await shell("scripts/stack", "status");
    expect(status.code).toBe(37);
    expect(status.out).toBe("machine-output\n");
    expect(status.err).toContain(zh ? "服务状态" : "list services");
    await writeFile(join(path, "deploy/app.env"), "ADMIN_PASSWORD='" + secret + "'\n");
    await writeFile(join(path, "bun"), "#!/bin/sh\nexit 43\n", { mode: 0o700 });
    const migrate = await shell("scripts/dev");
    expect(migrate.code).toBe(43);
    expect(migrate.err).toContain(zh ? "迁移" : "migration");
    const probe = await shell("deploy/verify-persistence.sh");
    await writeFile(join(path, "original.sh"), "set -eu\nimage=${1:?missing}\n");
    expect(probe.code).toBe((await shell("original.sh")).code);
    expect(probe.err).toContain(zh ? "镜像" : "image");
  });
}

test("CLI distinguishes PostgreSQL connection failures from query text without opening a real database", async () => {
  for (const command of ["db/migrate", "db/bootstrap-admin", "main"]) {
    const result = await run([...bun, "app/server/" + command + ".ts"], { ...fixture, LANG: "zh" });
    expect(result.code).toBe(1);
    expect(result.err).toStartWith("[DATABASE_CONNECT]");
    expect(result.err).toContain("无法连接");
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
    expect(result.err).toStartWith("[TOOL_CLUSTER_INIT]");
    expect(result.err).toContain("用途");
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
