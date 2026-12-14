import { startPluginTestContainer } from "../../__tests__/plugin-test-container";
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createPreviewWorkspace } from "@mothership/sandboxes/testing";
import { relayKey, resourceKey } from "@mothership/sandboxes";
import { pluginCompatibility } from "@mothership/dsh-integration/plugin-compatibility";
import { openDatabase } from "../../db/database";
import { withRustfs } from "../../__tests__/rustfs-fixture";
import { temporaryDatabase } from "../../__tests__/temporary-database";
import { enterpriseFixture } from "../../__tests__/enterprise-fixture";
import { previewTransport } from "./plugin-preview-transport";

const pg = process.env.MOTHERSHIP_TEST_DATABASE_URL;
if (!pg) throw Error("Set MOTHERSHIP_TEST_DATABASE_URL to a disposable PostgreSQL server with CREATEDB");
const owner = "plugin-preview-" + crypto.randomUUID();
const image = "mothership-dsh:" + owner;
const label = "mothership.qa.owner=" + owner;
const directory = await mkdtemp(join(tmpdir(), owner));
const secret = crypto.randomUUID(),
  clusterKey = crypto.randomUUID();
const stopped = Promise.withResolvers<void>();
process.once("SIGINT", stopped.resolve);
process.once("SIGTERM", stopped.resolve);
const env = { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR };
/** Keep Docker diagnostics and test credentials out of process output. */
async function docker(...args: string[]) {
  return dockerWithEnv({}, ...args);
}
/** Docker inherits instance credentials by environment name so they never appear in the command line. */
async function dockerWithEnv(extra: Record<string, string>, ...args: string[]) {
  const child = Bun.spawn(["docker", ...args], {
    env: { ...process.env, DOCKER_CONFIG: process.env.DOCKER_CONFIG ?? join(process.env.HOME!, ".docker"), ...extra },
    stdout: "pipe",
    stderr: "ignore",
  });
  const [code, output] = await Promise.all([child.exited, new Response(child.stdout).text()]);
  if (code) throw Error("Preview Docker " + args[0] + " failed (" + code + ")");
  return output.trim();
}
async function port() {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const selected = server.port!;
  await server.stop(true);
  return selected;
}
/** Seed ordinary built projects in an otherwise empty member workspace. */
async function projects() {
  const base = join(directory, "projects");
  await mkdir(base);
  for (const [name, version, fail] of [
    ["weekly-report", "1.0.0", false],
    ["weekly-update", "1.1.0", true],
    ["weekly-fixed", "1.2.0", false],
    ["monthly-report", "1.0.0-9007199254740993", false],
  ] as const) {
    const packageName = name === "monthly-report" ? "monthly-report-preview" : "weekly-report-preview";
    const dest = join(base, name);
    await mkdir(dest);
    await writeFile(
      join(dest, "package.json"),
      JSON.stringify({
        name: packageName,
        version,
        description: "周报助手，整理本周工作与待办事项。",
        type: "module",
        main: "host.mjs",
        engines: { dsh: pluginCompatibility.dshVersion },
        dsh: { bundle: { patch: "patch.yml" } },
      }),
    );
    await writeFile(
      join(dest, "host.mjs"),
      fail ? 'export function apply(){throw Error("fixture activation failure")}' : "export function apply(){}",
    );
    await writeFile(join(dest, "patch.yml"), JSON.stringify([{ insert: [{ id: packageName, name: packageName }] }]));
  }
  return base;
}
const client = openDatabase(pg).client;
try {
  await using isolated = await temporaryDatabase(pg, client);
  await withRustfs(async (rustfs) => {
    if ((await rustfs.runInit()).code !== 0) throw Error("Preview storage initialization failed");
    const storage = await rustfs.appConfig();
    const ports = new Map<string, number>();
    await using transport = await previewTransport(clusterKey, ports);
    await using cleanup = new AsyncDisposableStack();
    await docker("build", "--target", "probes", "--label", label, "-t", image, "-f", "packages/dsh-integration/image/Dockerfile", ".");
    cleanup.defer(() => docker("image", "rm", image).then(() => {}));
    const apiPort = await port(),
      gatewayPort = await port(),
      webPort = await port();
    const web = "http://localhost:" + webPort,
      api = "http://127.0.0.1:" + apiPort;
    const hostOrigin = "http://host.docker.internal:" + apiPort;
    const password = crypto.randomUUID();
    const users = await Promise.all([
      enterpriseFixture(isolated.db, undefined, { password, organizationName: "北区研发" }),
      enterpriseFixture(isolated.db, undefined, { password, organizationName: "南区研发" }),
    ]);
    const publisher = users[0]!;
    async function inviteMember(org: (typeof users)[number], email: string, session: string) {
      const invite = await org.request(org.identity.plugin, "/api/organizations/" + org.scope.organizationId + "/invitations", {
        cookie: org.cookie, body: { email, role: "member" },
      });
      if (!invite.ok) throw Error("Preview invitation failed " + invite.status);
      const { token } = await invite.json();
      const accept = await org.request(org.identity.plugin, "/api/invitations/accept", { cookie: session, body: { token } });
      if (!accept.ok) throw Error("Preview membership failed " + accept.status);
      const member = await accept.json();
      return { subscriber: email, scope: { organizationId: org.scope.organizationId, memberId: member.id } };
    }
    const workbenchUsers = [
      ...users,
      await inviteMember(publisher, publisher.actor.email, publisher.cookie),
      await inviteMember(users[1]!, publisher.subscriber, await publisher.signInMember()),
    ];
    const base = await projects();
    const state = {
      web,
      password,
      admin: users[0]!.actor.email,
      users: [] as { email: string; org: string; workspace: string; instance: string; container: string }[],
    };
    const start = (args: string[], extra: Record<string, string>) => {
      // Child servers receive only preview settings. In particular Bun must bypass the checkout's .env.
      const child = Bun.spawn([process.execPath, "--no-env-file", ...args], {
        env: { ...env, ...extra },
        stdout: "ignore",
        stderr: "ignore",
      });
      cleanup.defer(async () => {
        child.kill();
        await child.exited;
      });
      return child;
    };
    start(["app/server/main.ts"], {
      DATABASE_URL: isolated.url,
      BETTER_AUTH_SECRET: secret,
      PORT: String(apiPort),
      MOTHERSHIP_URL: web,
      WORKBENCH_DOMAIN: "localhost",
      WORKBENCH_PORT: String(gatewayPort),
      WORKBENCH_PUBLIC_PORT: String(gatewayPort),
      CLUSTER_URL: transport.url,
      CLUSTER_KEY: clusterKey,
      CLUSTER_POOL: owner,
      DSH_IMAGE: image,
      MOTHERSHIP_INTERNAL_HTTP: "true",
      MOTHERSHIP_INTERNAL_HTTP_ORIGINS: hostOrigin,
      MOTHERSHIP_RESOURCE_ORIGIN: hostOrigin,
      MOTHERSHIP_S3_ENDPOINT: storage.endpoint.href,
      MOTHERSHIP_S3_ACCESS_KEY: storage.accessKey,
      MOTHERSHIP_S3_SECRET_KEY: storage.secretKey,
      MOTHERSHIP_S3_BUCKET: storage.bucket,
      MOTHERSHIP_SKILL_ARTIFACT_DIR: join(directory, "skills"),
    });
    start(["app/node_modules/vite/bin/vite.js", "app/web", "--config", "app/web/vite.config.ts"], {
      WEB_HOST: "127.0.0.1",
      WEB_PORT: String(webPort),
      VITE_API_TARGET: api,
    });
    for (const [i, user] of workbenchUsers.entries()) {
      const container = owner + "-" + i;
      const { workspaceId, instance } = await createPreviewWorkspace(isolated.db, user.scope, image);
      await startPluginTestContainer(
        cleanup,
        (...args) =>
          dockerWithEnv(
            {
              HOME: "/data/home",
              MOTHERSHIP_RESOURCE_ORIGIN: hostOrigin,
              MOTHERSHIP_RELAY_KEY: relayKey(secret, instance),
              MOTHERSHIP_RESOURCE_TOKEN: resourceKey(secret, instance),
            },
            ...args,
          ),
        [
          "--name",
          container,
          "--label",
          label,
          "--cap-drop=ALL",
          "--security-opt",
          "no-new-privileges",
          "--user",
          "1000:1000",
          "--entrypoint",
          "node",
          "-p",
          "127.0.0.1::3080",
          ...(process.platform === "linux" ? ["--add-host", "host.docker.internal:host-gateway"] : []),
          "-e",
          "HOME",
          "-e",
          "MOTHERSHIP_RELAY_KEY",
          "-e",
          "MOTHERSHIP_RESOURCE_TOKEN",
          "-e",
          "MOTHERSHIP_RESOURCE_ORIGIN",
          image,
          "/opt/mothership/relay.mjs",
        ],
      );
      await docker("cp", base + "/.", container + ":/data/workspace");
      const nativePort = Number((await docker("port", container, "3080/tcp")).split(":").at(-1));
      ports.set(instance, nativePort);
      state.users.push({
        email: user.subscriber,
        org: user.scope.organizationId,
        workspace: workspaceId,
        instance,
        container,
      });
      let ready = false;
      for (let tries = 0; tries < 90 && !ready; tries++) {
        ready =
          (
            await fetch("http://127.0.0.1:" + nativePort + "/__mothership/ready", {
              headers: { "X-Mothership-Relay-Key": relayKey(secret, instance) },
            }).catch(() => null)
          )?.status === 204;
        if (!ready) await delay(500);
      }
      if (!ready) throw Error("Native DSH did not become ready");
    }
    if (!(await fetch(web + "/health")).ok) throw Error("Console did not become ready");
    const file = join(directory, "accounts.private.json");
    await writeFile(file, JSON.stringify(state), { mode: 0o600 });
    console.log("插件中心预览", web + "/plugins", "\n临时账号文件", file);
    await stopped.promise;
  });
} finally {
  await client.end();
  await rm(directory, { recursive: true, force: true });
}
