import { prepareHandoff } from "../workbench/__tests__/handoff";
import { afterAll, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { createServer as createHttpsServer } from "node:https";
import { createServer as createHttpServer } from "node:http";
import { connect } from "node:net";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createDshIntegration, createDshResourceViewer } from "@mothership/dsh-integration";
import { pluginCompatibility } from "@mothership/dsh-integration/plugin-compatibility";
import { createAgentsModule } from "@mothership/agents";
import { createSystemPublications } from "@mothership/publications";
import { createPluginsModule } from "@mothership/plugins";
import { pluginBrowserBindingHeader, pluginBrowserPath } from "@mothership/plugins/contracts";
import { createWorkbenchesModule, releaseRoutes } from "@mothership/workbenches";
import { dshManagedAppearancePath, dshUpdateInProgress, dshWorkbenchAppearancePath, type DshUpdateStatus } from "@mothership/dsh-integration/contracts";
import { openDatabase } from "../db/database";
import { createApp } from "../app";
import { createWorkbench } from "../workbench/gateway";
import { localPluginRuntime } from "../workbench/local-runtime";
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

for (const [scheme, mode] of [["https", "unsigned"], ["http", "unsigned"], ["http", "manager"], ["http", "update"], ["https", "rollback"]] as const)
test.skipIf(!database)(`native launcher pairs, opens DSH and reconnects over ${scheme} (${mode})`, async () => {
  await using isolated = await temporaryDatabase(url!, database!.client);
  const { identity, signInMember, scope, request, cookie } = await enterpriseFixture(isolated.db);
  const memberCookie = await signInMember();
  const memberActor = await identity.actor(new Headers({ cookie: memberCookie }));
  const { illustrated } = await import("./theme-fixture");
  const visualTheme = illustrated.contributes.theme;
  // Pin the human-facing locale independently of the host and exercise both on real signed and unsigned launches.
  const language = scheme === "https" ? "en_US.UTF-8" : "zh_CN.UTF-8";
  const connected = language.startsWith("en") ? "Connected." : "已连接";
  const directory = await mkdtemp(join(tmpdir(), "mothership-native-wt-"));
  const root = mode === "unsigned" || mode === "manager" ? source : await signedReleases(directory, mode === "rollback");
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
  const releases = root === source ? null : await releaseRoutes(join(directory, "next"), platform);
  // Use the real published entry and CLI. Preinstall dependencies without touching the user's npm cache.
  async function managerRelease() {
    const out = join(directory, "downloads");
    const built = Bun.spawnSync([node!, join(source, "src/install/build-release.mjs"), out, "installed"]);
    expect(built.exitCode).toBe(0);
    const installed = join(data, "releases", "installed");
    await mkdir(installed, { recursive: true });
    expect(Bun.spawnSync(["tar", "-xzf", join(out, "releases/installed/launcher.tar.gz"), "-C", installed]).exitCode).toBe(0);
    await symlink(join(source, "node_modules"), join(installed, "node_modules"), "junction");
    const manifest = await Bun.file(join(out, "v1/release.json")).json();
    const target = manifest.targets.find((t: { os: string }) => t.os !== "windows");
    await writeFile(join(installed, ".installed"), target.launcher.sha256 + ":" + target.lockfile.sha256);
    return releaseRoutes(out, platform);
  }
  const manager = mode === "manager" ? await managerRelease() : null;
  const local = createWorkbenchesModule({ db: isolated.db, identity, platformOrigin: platform,
    launcherRelease: (manager ?? releases)?.launcher, runtimeRelease: releases?.runtime,
    updateLocal: (request, binding, anchor) => gateway.updateLocal(request, binding, anchor),
    connectLocal: (...args) => gateway.connectLocal(...args),
    localHandoff: (...args) => gateway.localHandoff(...args),
  });
  // The launcher contacts the gateway by its advertised origin for enterprise API requests.
  const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const port = probe.port!;
  await probe.stop(true);
  const plugins = createPluginsModule({ db: isolated.db, identity, compatibility: pluginCompatibility,
    objectStore: null, verifyUploadProof: async () => false,
    ...localPluginRuntime(local, { resolveRuntime: async () => null, lockReceiptWorkspace: async () => false }) });
  // Check real organization grants through the same browser handoff that reads the theme.
  const deps = { db: isolated.db, identity };
  const agents = createAgentsModule({ ...deps,
    skills: createSystemPublications({ ...deps, kind: "skill" }),
    mcp: createSystemPublications({ ...deps, kind: "mcp" }),
  });
  const publisher = createApp(agents.plugin);
  const publish = async (path: string, body: object, method = "POST") => {
    const response = await request(publisher, "/api/agents" + path, { method, cookie, body });
    expect(response.ok).toBe(true);
    return (await response.json()).data;
  };
  const agent = await publish("", { key: "example", name: "Example",
    definition: { description: "Test helper", instructions: "Use the supplied context." } });
  await publish(`/${agent.id}/publish`, { revision: agent.revision });
  async function grant(organizationIds: string[]) {
    const current = await request(publisher, "/api/agents/" + agent.id, { cookie });
    const { revision } = (await current.json()).data;
    await publish(`/${agent.id}/organizations`, { revision, organizationIds }, "PATCH");
  }
  const viewer = createDshResourceViewer({ identity, agents, mcp: { current: async () => [] },
    skills: { current: async () => [], previewVersion: async () => { throw Error("No skill"); } },
    models: { workspaceCatalog: async () => [], personalUsage: async () => { throw Error("No usage"); } } });
  let unavailable = false;
  const gateway = createWorkbench({ identity, local: { ...local, catalog: {
    ...local.catalog,
    async authorizeRuntime(...args) {
      if (unavailable) throw new Error("Simulated authorization outage");
      return local.catalog.authorizeRuntime(...args);
    },
  } }, platformOrigin: new URL(platform), viewer,
    appearance: () => ({ name: "Test enterprise" }),
    workbenchAppearance: async userId => ({ brand: { name: "Test enterprise" }, theme: userId === memberActor?.userId ? visualTheme : null }),
    plugins: { browser: plugins.browser, actorSession: identity.actorSession,
      lockMemberSession: identity.lockWorkbenchMemberSession, lockTarget: async () => null },
    domain: "localhost", secure: false, relaySecret: "isolated-integration-secret", port });
  const listener = gateway.start({ hostname: "127.0.0.1", port });
  const transport = `http://127.0.0.1:${listener.port}`;
  let channels = 0;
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
  const app = createApp(local.plugin, ...(manager ? [manager.plugin] : []), ...(releases ? [releases.plugin, resources, plugins.plugin] : []));
  server.on("upgrade", (request, socket, head) => {
    if (request.url?.startsWith("/api/v1/local-workbenches/data/")) channels++;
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
  let droppedChallenges = 0;
  let disableDownloads = false;
  server.on("request", async (request, response) => {
    if (disableDownloads && request.url?.startsWith("/downloads/")) return response.writeHead(503).end();
    if (droppedChallenges > 0 && request.url === "/api/v1/local-workbenches/challenges") {
      droppedChallenges--;
      response.destroy();
      return;
    }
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
      env: { LC_ALL: language, PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: directory,
        MOTHERSHIP_LOCAL_WORKBENCH_ROOT: data, ...(scheme === "https" ? { NODE_EXTRA_CA_CERTS: certificate } : {}) },
      stdin: input === undefined ? "ignore" : new TextEncoder().encode(input), stdout: "pipe", stderr: "pipe",
      signal: AbortSignal.timeout(57_000),
    });
    const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    if (code !== 0) throw Error(`Native ${command} exited ${code}: ${stderr.trim()}`);
    return stdout;
  };
  const entry = join(directory, "改名 & 工作台.command");
  async function script(lines: string[]) {
    const child = Bun.spawn(["sh", entry], {
      env: { LC_ALL: language, PATH: dirname(node!) + ":" + process.env.PATH, HOME: process.env.HOME,
        TMPDIR: directory, MOTHERSHIP_LOCAL_WORKBENCH_ROOT: data },
      stdin: new TextEncoder().encode(lines.join("\n") + "\n"), stdout: "pipe", stderr: "pipe", signal: AbortSignal.timeout(60_000),
    });
    const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    if (code !== 0) throw Error("Manager failed " + stderr);
    return stdout + stderr;
  }
  async function openDirect(signOut = false) {
    const path = base + "/" + id;
    const item = (await (await member(path, "GET")).json()).data;
    expect(item.allowedActions).toContain("openLocal");
    const before = channels;
    const result = await member(path + "/connect", "POST", { mode: "local", expectedGeneration: item.bindingGeneration });
    expect(result.status).toBe(200);
    const data = (await result.json()).data;
    const { url, operationId } = data;
    const handoff = new URL(url);
    const receipt = path + "/local-handoffs/" + operationId;
    expect((await (await member(receipt, "GET")).json()).data.status).toBe("pending");
    const address = "http://127.0.0.1:" + handoff.port;
    const headers = { Host: handoff.host, Origin: handoff.origin };
    const { input } = await prepareHandoff(address, data, platform);
    const exchange = await fetch(address + "/_handoff", input);
    expect(exchange.status).toBe(204);
    const browser = { ...headers, Cookie: exchange.headers.getSetCookie()[0]!.split(";", 1)[0]! };
    expect((await fetch(address, { headers: browser })).status).toBe(401);
    const confirmed = await fetch(address + "/_handoff/confirm", { method: "POST",
      headers: { ...browser, "X-Mothership-Handoff": exchange.headers.get("X-Mothership-Handoff")! } });
    expect(confirmed.status).toBe(204);
    expect((await (await member(receipt, "GET")).json()).data.status).toBe("confirmed");
    expect((await (await member(receipt, "DELETE")).json()).data.status).toBe("confirmed");
    const native = await fetch(address, { headers: browser });
    expect(native.status).toBe(200);
    expect(await native.text()).toContain("@deepseek-ai/dsh-client-ui-directory-picker-browse");
    const connection = await fetch(address + "/api/v1/workbench/connection", { headers: browser });
    expect(connection.status).toBe(200);
    expect((await connection.json()).data).toMatchObject({ workspaceId: id, originId: handoff.hostname.split(".")[0]!.slice(2), mode: "local" });
    const account = await fetch(address + "/api/v1/workbench/resources/account", { headers: browser });
    expect((await account.json()).data).toMatchObject({ name: "Subscriber", workbench: { source: "local", name: item.name } });
    const visible = async () => {
      const catalog = await fetch(address + "/api/v1/workbench/resources/catalog", { headers: browser });
      const { data } = await catalog.json();
      expect(data.unavailableKinds).toBeUndefined();
      return data.resources.map((row: { id: string }) => row.id);
    };
    expect(await visible()).toEqual([]);
    await grant([scope.organizationId]);
    expect(await visible()).toEqual([agent.id]);
    const legacy = await fetch(address + dshWorkbenchAppearancePath, { headers: browser });
    expect((await legacy.json()).data).toEqual({ name: "Test enterprise" });
    const themed = await fetch(address + dshManagedAppearancePath, { headers: browser });
    expect((await themed.json()).data).toEqual({
      brand: { name: "Test enterprise" },
      visualTheme: {
        themeApiVersion: 1, light: visualTheme.light, dark: visualTheme.dark,
        font: visualTheme.metrics.font, scene: visualTheme.assets.scene,
      },
    });
    expect(await visible()).toEqual([agent.id]);
    await grant([]);
    expect(await visible()).toEqual([]);
    const catalog = await fetch(address + "/api/v1/workbench/plugins/catalog", { headers: browser });
    expect(catalog.status).toBe(200);
    expect(catalog.headers.get("X-Mothership-Plugin-Binding")).toBeTruthy();
    await catalog.body?.cancel();
    const Client = WebSocket as typeof WebSocket & (new (url: string, options: { headers: Record<string, string> }) => WebSocket);
    const socket = new Client("ws://127.0.0.1:" + handoff.port + "/api/remote.mux", { headers: browser });
    try {
      await new Promise<void>((resolve, reject) => {
        socket.onopen = () => resolve();
        socket.onerror = () => reject(new Error("Local native WebSocket failed"));
      });
      const events = (streamId: string) => new Promise<unknown>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Native events stream timed out")), 5000);
        socket.onmessage = event => {
          const frame = JSON.parse(event.data);
          if (frame.streamId !== streamId) return;
          clearTimeout(timer);
          resolve(frame);
        };
        socket.send(JSON.stringify({ type: "open", streamId, endpoint: "$events", payload: { args: {} } }));
      });
      expect(await events("live")).toMatchObject({ type: "item", value: { type: "ready" } });
      unavailable = true;
      try {
        expect(await events("offline")).toMatchObject({ type: "error", error: { code: "gateway/service-unavailable" } });
      } finally { unavailable = false; }
      socket.send(JSON.stringify({ type: "cancel", streamId: "live" }));
      expect(await events("recovered")).toMatchObject({ type: "item", value: { type: "ready" } });
      expect(channels).toBe(before);
      if (signOut) {
        const loggedOut = await request(identity.plugin, "/api/auth/sign-out", { cookie: memberCookie, body: {} });
        expect(loggedOut.status).toBe(200);
        const deadline = Date.now() + 5000;
        while (socket.readyState !== WebSocket.CLOSED && Date.now() < deadline) await Bun.sleep(50);
        expect(socket.readyState).toBe(WebSocket.CLOSED);
        expect((await fetch(address, { headers: browser })).status).toBe(401);
      }
    } finally { socket.close(); }
    return handoff.port;
  }
  async function open() {
    const deadline = Date.now() + 20_000;
    while (local.connections.current(id!)?.dshState !== "ready" && Date.now() < deadline) await Bun.sleep(100);
    expect(local.connections.current(id!)?.launcherVersion).toBe((await Bun.file(join(root, "package.json")).json()).version);
    const listing = (await (await member(base, "GET")).json()).data;
    const row = listing.find((entry: { id: string }) => entry.id === id);
    expect(row.canToggleAutostart).toBe(releases || manager ? true : undefined);
    expect(row.canDownloadManager).toBe(releases || manager ? true : undefined);
    expect(row.launcherUpdateAvailable).toBeUndefined();
    const connected = await member(base + "/" + id + "/connect", "POST", {});
    if (!connected.ok) throw new Error(`Connect status ${connected.status}: ${await connected.text()}`);
    const { url: handoff, input } = await prepareHandoff(transport, (await connected.json()).data, platform);
    const headers = { Host: handoff.host, Origin: handoff.origin };
    const session = await fetch(transport + "/_handoff", input);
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
    const first = (await enroll.json()).data as { workbench: { id: string; name: string; targetOS: string };
      pairing: { id: string; expiresAt: string }; code: string };
    id = first.workbench.id;
    if (manager) {
      const template = await (await fetch(platform + "/downloads/local-workbench/v1/manage.sh")).text();
      const payload = Buffer.from(JSON.stringify({ platform, workbench: id, os: first.workbench.targetOS, name: first.workbench.name,
        pairing: first.pairing.id, code: first.code, expectedGeneration: 0, expiresAt: first.pairing.expiresAt })).toString("base64url");
      await writeFile(entry, template.replace("@WORKBENCH_PAYLOAD@", payload), { mode: 0o600 });
      const result = await script([project, "y", "n", ""]);
      expect(result.includes(first.code)).toBe(false);
      expect(result).toContain("已绑定本机");
      expect(result).toContain("是否在登录电脑时启动此工作台");
    } else expect(await run("pair", ["--pairing", first.pairing.id, "--project", project], first.code + "\n")).toContain(connected);
    const original = await open();
    const localPort = await openDirect();
    let expected: string | null = null;
    if (releases) {
      expect(grants).toBe(1);
      // Simulate process shutdown while the device grant is fresh. A different model rules out cached results.
      local.close();
      modelId = crypto.randomUUID();
      expect(await open()).toBe(original);
      expect(await openDirect()).toBe(localPort);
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
      expect(await openDirect()).toBe(localPort);
      expect(grants).toBe(2);
    }
    if (manager) {
      const originalInstance = local.connections.current(id)!.originId;
      disableDownloads = true;
      const offline = await script(["5", "2", "y", "1", "0"]);
      expect(offline).toContain("正在使用本地菜单");
      expect(offline).toContain("使用本机版本");
      expect(offline).toContain("已停止");
      expect(offline).not.toContain("项目目录");
      expect(await open()).toBe(original);
      disableDownloads = false;
      const updated = await script(["3", "y", "5", "0"]);
      expect(updated).toContain("重启并更新");
      expect(updated).not.toContain("是否在登录电脑时启动此工作台");
      expect(await open()).toBe(original);
      expect(local.connections.current(id)!.originId).toBe(originalInstance);
      return;
    }
    const loginInstance = local.connections.current(id)!.originId;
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
    if (mode === "unsigned" && scheme === "http") {
      // Execute exactly what a login item runs, without changing the test machine's system settings.
      await expect(run("login", ["--root", data, "--instance", crypto.randomUUID()])).rejects.toThrow();
      expect(local.connections.current(id)).toBeNull();
      const args = ["--root", data, "--instance", loginInstance];
      // Wi-Fi or VPN may take longer than the sign-in session to come online.
      droppedChallenges = 2;
      expect(await run("login", args)).toBe("");
      await open();
      expect(droppedChallenges).toBe(0);
      const active = local.connections.current(id);
      await run("login", args);
      await Bun.sleep(300);
      expect(local.connections.current(id)).toBe(active);
    } else expect(await run("resume")).toContain(connected);
    expect(await open()).toBe(original);
    if (releases) expect((await diagnostic()).runningSha256).toBe(expected);
    await openDirect(true);
  } finally {
    if (id) await run("stop").catch(() => undefined);
    local.close();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await listener.stop();
    await rm(directory, { recursive: true, force: true });
  }
}, 130_000);
