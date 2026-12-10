import { afterAll, expect, test } from "bun:test";
import { createServer } from "node:https";
import { connect } from "node:net";
import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createWorkbenchesModule } from "@mothership/workbenches";
import { openDatabase } from "../db/database";
import { createApp } from "../app";
import { createWorkbench } from "../workbench/gateway";
import { enterpriseFixture } from "./enterprise-fixture";
import { temporaryDatabase } from "./temporary-database";

const url = process.env.MOTHERSHIP_TEST_DATABASE_URL;
const node = process.env.MOTHERSHIP_LOCAL_WORKBENCH_TEST_NODE;
const database = url && node ? openDatabase(url) : undefined;
const launcher = fileURLToPath(new URL("../../../packages/local-workbench-launcher/src/cli.mjs", import.meta.url));
afterAll(() => database?.client.end());

test.skipIf(!database)("a real native launcher pairs, opens DSH and reconnects to its original card", async () => {
  await using isolated = await temporaryDatabase(url!, database!.client);
  const { identity, signInMember, scope } = await enterpriseFixture(isolated.db);
  const memberCookie = await signInMember();
  const directory = await mkdtemp(join(tmpdir(), "mothership-native-wt-"));
  const project = join(directory, "本地 项目");
  const data = join(directory, "测试 工作台资料");
  await mkdir(project);
  const certificate = join(directory, "cert.pem");
  const key = join(directory, "key.pem");
  const generated = Bun.spawnSync(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key,
    "-out", certificate, "-days", "1", "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1"], { stderr: "ignore" });
  expect(generated.exitCode).toBe(0);
  const ca = await readFile(certificate, "utf8");
  const tls = createServer({ cert: ca, key: await readFile(key) });
  await new Promise<void>((resolve, reject) => {
    tls.once("error", reject);
    tls.listen(0, "127.0.0.1", () => resolve());
  });
  const address = tls.address();
  if (!address || typeof address === "string") throw new Error("No TLS listener");
  const platform = `https://127.0.0.1:${address.port}`;
  const local = createWorkbenchesModule({ db: isolated.db, identity, platformOrigin: platform,
    connectLocal: (request, binding, returnTo) => gateway.connectLocal(request, binding, returnTo),
  });
  const gateway = createWorkbench({ identity, local, localPlatformOrigin: new URL(platform),
    domain: "localhost", secure: false, relaySecret: "isolated-integration-secret", port: 0 });
  const listener = gateway.start({ hostname: "127.0.0.1", port: 0 });
  const transport = `http://127.0.0.1:${listener.port}`;
  const app = createApp(local.plugin);
  tls.on("upgrade", (request, socket, head) => {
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
  tls.on("request", async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const bytes = Buffer.concat(chunks);
    const output = await app.handle(new Request(new URL(request.url!, platform), {
      method: request.method, headers: new Headers(request.headers as Record<string, string>),
      ...(bytes.byteLength ? { body: bytes } : {}),
    }));
    response.writeHead(output.status, Object.fromEntries(output.headers));
    response.end(Buffer.from(await output.arrayBuffer()));
  });
  const base = `/api/organizations/${scope.organizationId}/workbenches`;
  const member = (path: string, method: string, body?: unknown) => app.handle(new Request(platform + path, {
    method, headers: { Cookie: memberCookie, Origin: platform, "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  }));
  let id: string | undefined;
  const run = async (command: string, args: string[] = [], input?: string) => {
    const child = Bun.spawn([node!, launcher, command, "--platform", platform, "--workbench", id!, ...args], {
      cwd: project,
      env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: directory,
        MOTHERSHIP_LOCAL_WORKBENCH_ROOT: data, NODE_EXTRA_CA_CERTS: certificate },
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
    const handoff = new URL((await connected.json() as { url: string }).url);
    const headers = { Host: handoff.host, Origin: handoff.origin };
    const session = await fetch(transport + "/_handoff", { method: "POST", headers, body: handoff.hash.slice(1) });
    expect(session.status).toBe(204);
    const native = await fetch(transport + "/", { headers: { ...headers, Cookie: session.headers.getSetCookie()[0]!.split(";", 1)[0]! } });
    expect(native.status).toBe(200);
    expect(native.headers.get("Content-Type")).toContain("text/html");
    expect((await native.text()).length).toBeGreaterThan(100);
    return handoff.hostname;
  }
  try {
    const enroll = await member(base + "/local", "POST", { name: "隔离原生 DSH", targetOS: process.platform === "darwin" ? "macos" : "linux" });
    expect(enroll.status).toBe(201);
    const first = await enroll.json() as { workbench: { id: string }; pairing: { id: string }; code: string };
    id = first.workbench.id;
    expect(await run("pair", ["--pairing", first.pairing.id, "--project", project], first.code + "\n")).toContain("已连接");
    const original = await open();
    await run("stop");
    for (let i = 0; i < 100 && local.connections.current(id); i++) await Bun.sleep(50);
    expect(local.connections.current(id)).toBeNull();
    expect(await run("resume")).toContain("已连接");
    expect(await open()).toBe(original);
  } finally {
    if (id) await run("stop").catch(() => undefined);
    local.close();
    tls.closeAllConnections();
    await new Promise<void>(resolve => tls.close(() => resolve()));
    await listener.stop();
    await rm(directory, { recursive: true, force: true });
  }
}, 130_000);
