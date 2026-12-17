import { afterAll, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { createServer as createHttpsServer } from "node:https";
import { createServer as createHttpServer } from "node:http";
import { connect } from "node:net";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Elysia } from "elysia";
import { createDshIntegration } from "@mothership/dsh-integration";
import { pluginBrowserBindingHeader, pluginBrowserPath } from "@mothership/plugins/contracts";
import { createWorkbenchesModule, releaseRoutes } from "@mothership/workbenches";
import { dshUpdateInProgress, type DshUpdateStatus } from "@mothership/dsh-integration/contracts";
import { openDatabase } from "../db/database";
import { createApp } from "../app";
import { createWorkbench } from "../workbench/gateway";
import { manifestAccess } from "../workbench/manifest-access";
import { enterpriseFixture } from "./enterprise-fixture";
import { temporaryDatabase } from "./temporary-database";

const url = process.env.MOTHERSHIP_TEST_DATABASE_URL;
const node = process.env.MOTHERSHIP_LOCAL_WORKBENCH_TEST_NODE;
const database = url && node ? openDatabase(url) : undefined;
const source = fileURLToPath(new URL("../../../packages/local-workbench-launcher", import.meta.url));
afterAll(() => database?.client.end());

/** Install a signed base offline and publish only the next release to the test gateway. */
async function signedReleases(directory: string, broken: boolean) {
  const key = join(directory, "signing.pem");
  await writeFile(key, generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
  const installed = join(directory, "initial");
  const managed = join(directory, "managed");
  await mkdir(installed);
  const builder = fileURLToPath(new URL("../../../packages/dsh-integration/image/build/local.mjs", import.meta.url));
  const result = Bun.spawnSync([node!, builder, managed, join(source, "node_modules")]);
  if (result.exitCode !== 0) throw Error(result.stderr.toString());
  for (const [index, id] of ["first", "next"].entries()) {
    if (index && broken) await writeFile(join(managed, "runtime-sync.mjs"), "throw new Error('invalid candidate');");
    const build = Bun.spawnSync([node!, join(source, "src/install/build-release.mjs"), join(directory, id), id, managed], {
      env: { ...process.env, MOTHERSHIP_LOCAL_RUNTIME_SIGNING_KEY_FILE: key, MOTHERSHIP_LOCAL_RUNTIME_SEQUENCE: String(index + 1) },
    });
    if (build.exitCode !== 0) throw Error(build.stderr.toString());
  }
  const archive = join(directory, "first/releases/first/launcher.tar.gz");
  expect(Bun.spawnSync(["tar", "-xzf", archive, "-C", installed]).exitCode).toBe(0);
  await symlink(join(source, "node_modules"), join(installed, "node_modules"), "junction");
  return installed;
}

for (const [scheme, mode] of [["https", "unsigned"], ["http", "unsigned"], ["http", "update"], ["https", "rollback"]] as const)
test.skipIf(!database)(`native launcher pairs, opens DSH and reconnects over ${scheme} (${mode})`, async () => {
  await using isolated = await temporaryDatabase(url!, database!.client);
  const { identity, signInMember, scope } = await enterpriseFixture(isolated.db);
  const memberCookie = await signInMember();
  const directory = await mkdtemp(join(tmpdir(), "mothership-native-wt-"));
  const root = mode === "unsigned" ? source : await signedReleases(directory, mode === "rollback");
  let launcher = join(root, "src/cli.mjs");
  const project = join(directory, "本地 项目");
  const data = join(directory, "测试 工作台资料");
  const childDirectory = join(project, "子目录");
  await mkdir(childDirectory, { recursive: true });
  const certificate = join(directory, "cert.pem");
  const key = join(directory, "key.pem");
  const listenerForDevices = async () => {
    if (scheme === "http") return createHttpServer();
    const generated = Bun.spawnSync(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key,
      "-out", certificate, "-days", "1", "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1"], { stderr: "ignore" });
    expect(generated.exitCode).toBe(0);
    const ca = await readFile(certificate, "utf8");
    return createHttpsServer({ cert: ca, key: await readFile(key) });
  };
  const server = await listenerForDevices();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No device-facing listener");
  const platform = `${scheme}://127.0.0.1:${address.port}`;
  const releases = mode === "unsigned" ? null : await releaseRoutes(join(directory, "next"), platform);
  const local = createWorkbenchesModule({ db: isolated.db, identity, platformOrigin: platform,
    runtimeRelease: releases?.runtime,
    updateLocal: (request, binding, anchor) => gateway.updateLocal(request, binding, anchor),
    connectLocal: (request, binding, returnTo) => gateway.connectLocal(request, binding, returnTo),
  });
  const gateway = createWorkbench({ identity, local, localPlatformOrigin: new URL(platform),
    plugins: {
      actorSession: identity.actorSession,
      lockMemberSession: identity.lockWorkbenchMemberSession,
      lockTarget: async () => null,
      browser: async () => Response.json([]),
    },
    domain: "localhost", secure: false, relaySecret: "isolated-integration-secret", port: 0 });
  const listener = gateway.start({ hostname: "127.0.0.1", port: 0 });
  const transport = `http://127.0.0.1:${listener.port}`;
  let modelId = crypto.randomUUID();
  let grants = 0;
  const resources = createDshIntegration({
    access: manifestAccess("fixture", null, local.runtime),
    models: { current: async () => [{
      resource: { id: modelId, key: "example", name: "Example", kind: "model" as const,
        organizationId: scope.organizationId, updatedAt: new Date() },
      version: { id: modelId, resourceId: modelId, number: 1, publishedAt: new Date(), withdrawnAt: null,
        definition: { alias: "example", contextWindow: 64000, baseURL: "https://model.example", apiKey: "fixture" } },
    }] },
    skills: { current: async () => [] }, mcp: { current: async () => [] }, agents: { roster: async () => [] },
  });
  const plugins = new Elysia().get("/api/v1/runtime/plugins/context", async ({ request, status }) => {
    const binding = await local.runtime.identity(request);
    return binding ? { workspaceId: binding.workspaceId, instanceId: binding.originId } :
      status(401, { code: "INVALID_RUNTIME_CREDENTIAL", error: "Invalid credential" });
  });
  const app = createApp(local.plugin, ...(releases ? [releases.plugin, resources, plugins] : []));
  server.on("upgrade", (request, socket, head) => {
    const upstream = connect(listener.port!, "127.0.0.1");
    const close = () => { upstream.destroy(); socket.destroy(); };
    upstream.once("error", close);
    socket.once("error", close);
    upstream.once("connect", () => {
      const headers = [];
      for (let i = 0; i < request.rawHeaders.length; i += 2) headers.push(request.rawHeaders[i] + ": " + request.rawHeaders[i + 1]);
      upstream.write(`${request.method} ${request.url} HTTP/1.1\r\n${headers.join("\r\n")}\r\n\r\n`);
      if (head.byteLength) upstream.write(head);
      upstream.pipe(socket).pipe(upstream);
    });
  });
  server.on("request", async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const bytes = Buffer.concat(chunks);
    const output = await app.handle(new Request(new URL(request.url!, platform), {
      method: request.method, headers: new Headers(request.headers as Record<string, string>),
      ...(bytes.byteLength ? { body: bytes } : {}),
    }));
    if (request.url === "/api/v1/local-workbenches/runtime-tokens" && output.ok) grants++;
    response.writeHead(output.status, Object.fromEntries(output.headers));
    response.end(Buffer.from(await output.arrayBuffer()));
  });
  const base = `/api/organizations/${scope.organizationId}/workbenches`;
  const member = (path: string, method: string, body?: unknown) => app.handle(new Request(platform + path, {
    method, headers: { Cookie: memberCookie, Origin: platform, "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  }));
  let id: string | undefined;
  async function diagnostic(): Promise<DshUpdateStatus> {
    const response = await member(base + "/" + id + "/dsh-update", "GET");
    expect(response.status).toBe(200);
    return (await response.json()).data;
  }
  const run = async (command: string, args: string[] = [], input?: string) => {
    const child = Bun.spawn([node!, launcher, command, "--platform", platform, "--workbench", id!, ...args], {
      cwd: project,
      env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: directory,
        MOTHERSHIP_LOCAL_WORKBENCH_ROOT: data, ...(scheme === "https" ? { NODE_EXTRA_CA_CERTS: certificate } : {}) },
      stdin: input === undefined ? "ignore" : new TextEncoder().encode(input), stdout: "pipe", stderr: "pipe",
      signal: AbortSignal.timeout(57_000),
    });
    const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    if (code !== 0) throw Error(`Native ${command} exited ${code}: ${stderr.trim()}`);
    return stdout;
  };
  async function open() {
    const deadline = Date.now() + 20_000;
    while (local.connections.current(id!)?.dshState !== "ready" && Date.now() < deadline) await Bun.sleep(100);
    const connected = await member(base + "/" + id + "/connect", "POST", {});
    if (!connected.ok) throw new Error(`Connect status ${connected.status}: ${await connected.text()}`);
    const handoff = new URL(((await connected.json()).data as { url: string }).url);
    const headers = { Host: handoff.host, Origin: handoff.origin };
    const session = await fetch(transport + "/_handoff", { method: "POST", headers, body: handoff.hash.slice(1) });
    expect(session.status).toBe(204);
    const authenticated = { ...headers, Cookie: session.headers.getSetCookie()[0]!.split(";", 1)[0]! };
    const native = await fetch(transport + "/", { headers: authenticated });
    expect(native.status).toBe(200);
    expect(native.headers.get("Content-Type")).toContain("text/html");
    const html = await native.text();
    expect(html).toContain("@deepseek-ai/dsh-client-ui-directory-picker-browse");
    expect(html).not.toContain("@deepseek-ai/dsh-client-ui-directory-picker-native");
    async function rpc(method: string, args: object = {}) {
      const response = await fetch(transport + "/api/" + method, {
        method: "POST", headers: { ...authenticated, "Content-Type": "application/json" },
        body: JSON.stringify({ type: "client-request", rpcId: crypto.randomUUID(), method, payload: { args } }),
      });
      expect(response.status).toBe(200);
      const { result } = await response.json();
      expect(result.ok, method).toBe(true);
      return result.value;
    }
    expect(await rpc("directoryPicker/list", { path: project })).toMatchObject({ entries: [{ path: childDirectory }] });
    if (releases) {
      expect(html).toContain("@mothership/dsh-plugins");
      const until = Date.now() + 12_000;
      const hasModel = async () => (await rpc("session/modelCatalog")).groups.some(
        (group: { id: string }) => group.id === "enterprise-" + modelId);
      while (!await hasModel() && Date.now() < until) await Bun.sleep(250);
      expect(await hasModel()).toBe(true);
      const catalog = await fetch(transport + pluginBrowserPath + "/catalog", { headers: authenticated });
      expect(catalog.status).toBe(200);
      const binding = catalog.headers.get(pluginBrowserBindingHeader);
      expect(binding).toBeTruthy();
      await catalog.body?.cancel();
      const inventory = await rpc("mothershipPluginInstall/invoke", { input: { method: "inventory", binding } });
      expect(inventory.ok).toBeArray();
    }
    return handoff.hostname;
  }
  try {
    const enroll = await member(base + "/local", "POST", { name: "隔离原生 DSH", targetOS: process.platform === "darwin" ? "macos" : "linux" });
    expect(enroll.status).toBe(201);
    const first = (await enroll.json()).data as { workbench: { id: string }; pairing: { id: string }; code: string };
    id = first.workbench.id;
    expect(await run("pair", ["--pairing", first.pairing.id, "--project", project], first.code + "\n")).toContain("已连接");
    const original = await open();
    let expected: string | null = null;
    if (releases) {
      expect(grants).toBe(1);
      // Simulate process shutdown while the device grant is fresh. A different model rules out cached results.
      local.close();
      modelId = crypto.randomUUID();
      expect(await open()).toBe(original);
      expect(grants).toBe(2);
      const before = await diagnostic();
      expect(before.compatible).toBe(true);
      expect(before.runningSha256).not.toBe(before.recommendedSha256);
      const requestId = crypto.randomUUID();
      const connection = local.connections.current(id);
      const confirm = () => member(base + "/" + id + "/dsh-update", "POST", {
        requestId, expectedInstanceId: before.instanceId, expectedRunningSha256: before.runningSha256,
        expectedRecommendedSha256: before.recommendedSha256,
      });
      expect((await confirm()).status).toBe(202);
      const deadline = Date.now() + 60_000;
      const phase = mode === "update" ? "ready" : "rolledBack";
      let status = await diagnostic();
      while (dshUpdateInProgress(status.operation?.phase) && Date.now() < deadline) {
        await Bun.sleep(250);
        status = await diagnostic();
      }
      expected = mode === "update" ? before.recommendedSha256 : before.runningSha256;
      expect(status).toMatchObject({ dsh: "ready", runningSha256: expected, operation: { requestId, phase } });
      expect(local.connections.current(id)).toBe(connection);
      expect((await confirm()).status).toBe(200);
      expect(await open()).toBe(original);
      expect(grants).toBe(2);
    }
    await run("stop");
    for (let i = 0; i < 100 && local.connections.current(id); i++) await Bun.sleep(50);
    expect(local.connections.current(id)).toBeNull();
    if (mode === "rollback") {
      // The console's resume command installs the latest launcher. Its embedded runtime failed earlier.
      const latest = join(directory, "latest");
      await mkdir(latest);
      const archive = join(directory, "next/releases/next/launcher.tar.gz");
      expect(Bun.spawnSync(["tar", "-xzf", archive, "-C", latest]).exitCode).toBe(0);
      await symlink(join(source, "node_modules"), join(latest, "node_modules"), "junction");
      launcher = join(latest, "src/cli.mjs");
    }
    expect(await run("resume")).toContain("已连接");
    expect(await open()).toBe(original);
    if (releases) expect((await diagnostic()).runningSha256).toBe(expected);
  } finally {
    if (id) await run("stop").catch(() => undefined);
    local.close();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await listener.stop();
    await rm(directory, { recursive: true, force: true });
  }
}, 130_000);
