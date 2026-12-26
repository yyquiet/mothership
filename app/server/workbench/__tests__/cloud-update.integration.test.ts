import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { DshReleaseDescriptor, DshUpdateStatus } from "@mothership/dsh-integration/contracts";
import { relayKey } from "@mothership/sandboxes";
import { createWorkbench } from "../gateway";
import { createCloudDshRelease } from "@mothership/dsh-integration";
import { archiveManagedDirectory } from "@mothership/dsh-integration/cloud-release-build";

const image = process.env.CLOUD_DSH_TEST_IMAGE;
const releaseDir = process.env.CLOUD_DSH_TEST_RELEASE_DIR;

async function docker(...args: string[]) {
  const child = Bun.spawn(["docker", ...args], { stdout: "pipe", stderr: "pipe" });
  const [code, output, error] = await Promise.all([
    child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
  ]);
  if (code) throw new Error("Docker " + args[0] + " failed: " + error);
  return output.trim();
}

async function waitFor<T>(read: () => Promise<T>, done: (value: T) => boolean) {
  const deadline = Date.now() + 70_000;
  let value: T;
  do {
    value = await read();
    if (done(value)) return value;
    await Bun.sleep(250);
  } while (Date.now() < deadline);
  throw new Error("DSH did not reach expected state: " + JSON.stringify(value));
}

test.skipIf(!image || !releaseDir)("real DSH updates Relay and DSH, rolls back offline and recovers in the same sandbox", async () => {
  const published = await createCloudDshRelease(releaseDir!, { key: id => relayKey("isolated-cloud-test", id), active: async id => id === instanceId });
  const initial = published.descriptor;
  const sourceArchive = new Bun.Archive(await Bun.file(join(releaseDir!, "managed.tar.gz")).bytes());
  const source = await sourceArchive.files();
  const appearance = await source.get("appearance/host.mjs")!.text();
  const marker = "cloud-dsh-update-test";
  const relay = await source.get("relay.mjs")!.text();
  async function repack(host: string, runtime = relay) {
    const stage = await mkdtemp(join(tmpdir(), "mothership-cloud-update-"));
    try {
      await Promise.all(Array.from(source, async ([path, blob]) => {
        const output = join(stage, path);
        await mkdir(dirname(output), { recursive: true });
        await Bun.write(output, path === "appearance/host.mjs" ? host : path === "relay.mjs" ? runtime : blob);
      }));
      const bytes = await archiveManagedDirectory(stage);
      return { bytes, descriptor: { ...initial, bytes: bytes.byteLength, sha256: createHash("sha256").update(bytes).digest("hex") } };
    } finally { await rm(stage, { recursive: true, force: true }); }
  }
  function withMarker(value: number) {
    const host = appearance.replace("text: bootstrapCss", `text: bootstrapCss + ":root { --${marker}: ${value}; }"`);
    if (host === appearance) throw Error("Unable to mark the fixture Host");
    // Independently observe Relay HTTP behavior and a startup side effect inside the unchanged container.
    const runtime = relay.replace("await launch(overlay);",
      'await (await import("node:fs/promises")).writeFile("/tmp/qa-launch", "' + value + '"); await launch(overlay);')
      .replace("res.writeHead(response.status);", 'res.setHeader("X-QA-Relay", "' + value + '"); res.writeHead(response.status);');
    return repack(host, runtime);
  }
  const newer = await withMarker(1);
  const fixed = await withMarker(2);
  const broken = await repack("export function apply() { process.exit(1); }\n");
  const brokenRelay = await repack(appearance, relay.replace("await launch(overlay);", "process.exit(1);"));
  // Keep the process alive past Bootstrap's readiness deadline to exercise timeout and group cleanup.
  const stalled = await repack(appearance, relay.replace("await launch(overlay);", "await sleep(60_000);"));
  const interrupted = await repack(appearance, relay.replace("await launch(overlay);",
    'await (await import("node:fs/promises")).writeFile("/tmp/qa-cutover", "ready"); await sleep(45_000);'));
  const updates = new Map([newer, fixed, broken, brokenRelay, stalled, interrupted].map(release => [release.descriptor.sha256, release]));
  let current = "initial-download-unavailable";
  const downloads = Bun.serve({ hostname: "0.0.0.0", port: 0, async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === "/api/v1/runtime/manifest")
      return Response.json({ requestId: crypto.randomUUID(), data: { format: 1, defaultModel: null, models: [], skills: [], mcp: [], agents: [], directSkillIds: [] } });
    const sha = path.split("/").at(-1);
    if (sha !== current) return new Response(null, { status: 404 });
    if (sha === initial.sha256) return published.routes.handle(request);
    const release = sha && updates.get(sha);
    return release ? new Response(release.bytes) : new Response(null, { status: 404 });
  } });

  const instanceId = crypto.randomUUID(), workspaceId = crypto.randomUUID(), organizationId = crypto.randomUUID();
  const cont = "mothership-cloud-update-qa-" + instanceId;
  const secret = "isolated-cloud-test";
  const key = relayKey(secret, instanceId);
  let cluster: ReturnType<typeof Bun.serve> | undefined;
  let started = false;
  try {
    await docker("run", "--detach", "--pull=never", "--name", cont, "-p", "127.0.0.1::3080",
      // Some local Docker VMs resolve the host alias via an external DNS proxy.
      ...(process.env.CLOUD_DSH_TEST_HOST_IP ? ["--add-host", "host.docker.internal:" + process.env.CLOUD_DSH_TEST_HOST_IP] : []),
      "--mount", "type=volume,destination=/data",
      "-e", "MOTHERSHIP_RELAY_KEY=" + key, "-e", "MOTHERSHIP_DSH_INSTANCE_ID=" + instanceId,
      "-e", "MOTHERSHIP_DSH_RELEASE_ORIGIN=http://host.docker.internal:" + downloads.port,
      "-e", "MOTHERSHIP_RESOURCE_ORIGIN=http://host.docker.internal:" + downloads.port,
      "-e", "MOTHERSHIP_RESOURCE_TOKEN=fixture-runtime",
      "-e", "MOTHERSHIP_DSH_INITIAL_RELEASE=" + JSON.stringify(initial), image!);
    started = true;
    let address = "http://" + await docker("port", cont, "3080/tcp");
    const inspect = () => docker("inspect", "--format", "{{.Id}} {{.Image}} {{.State.StartedAt}} {{json .Mounts}}", cont);
    const originalContainer = await inspect();
    const internal = (path: string) => fetch(address + path, { headers: { "X-Mothership-Relay-Key": key } });
    const diagnostic = () => internal("/__mothership/diagnostic").then(r => r.json());
    await waitFor(() => diagnostic().catch(() => null), value => value?.dsh === "failed");
    expect((await diagnostic()).runtimeUpdate).toMatchObject({ selectedSha256: null, lastError: "RELEASE_CHANGED" });
    expect((await fetch(address + "/__mothership/diagnostic")).status).toBe(403);
    expect(await docker("exec", "-u", "1000", cont, "sh", "-c",
      "test ! -w /opt/mothership/releases && test ! -w /opt/mothership/bootstrap.mjs && echo protected")).toBe("protected");
    await docker("exec", "-u", "0", cont, "sh", "-c",
      "printf '#!/bin/sh\\necho retained\\n' >/usr/local/bin/qa-retained && chmod +x /usr/local/bin/qa-retained");
    await docker("exec", "-u", "1000", cont, "sh", "-c", "printf existing >/data/workspace/test.txt");
    cluster = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
      const path = new URL(request.url).pathname.split("/proxy/3080")[1];
      if (!path || request.headers.get("authorization") !== "Bearer fixture") return new Response(null, { status: 404 });
      return fetch(address + path, { method: request.method, body: request.body, headers: request.headers });
    } });
    const consoleOrigin = "https://console.example.test";
    const url = consoleOrigin + `/api/organizations/${organizationId}/sandboxes/${workspaceId}/dsh-update`;
    const target = { instanceId, providerId: "native", memberId: "member", expiresAt: new Date(Date.now() + 600_000) };
    const workbench = (descriptor: DshReleaseDescriptor) => createWorkbench({ platformOrigin: new URL("https://console.example.test"),
      identity: { actor: async headers => headers.get("cookie") === "qa=owner" ?
        { userId: "owner", name: "Owner", email: "owner@example.test", platformAdmin: false } : null },
      workspaces: { ownedTarget: async () => target, adminTarget: async () => { throw Error("unused"); } },
      cluster: { url: cluster!.url, key: "fixture" }, relaySecret: secret,
      domain: "localhost", port: 0, secure: false, cloudRelease: { descriptor, consoleOrigin },
    }).plugin;
    const chosen = async (descriptor: DshReleaseDescriptor, expected: string | null) => {
      current = descriptor.sha256;
      const app = workbench(descriptor);
      const headers = { Cookie: "qa=owner", Origin: consoleOrigin, "Content-Type": "application/json" };
      const read = async () => {
        const result = await app.handle(new Request(url, { headers }));
        if (!result.ok) throw Error("Update status " + result.status + ": " + await result.text());
        return result.json() as Promise<DshUpdateStatus>;
      };
      expect((await read()).runningSha256).toBe(expected);
      const requestId = crypto.randomUUID();
      const response = await app.handle(new Request(url, { method: "POST", headers, body: JSON.stringify({
        requestId, expectedInstanceId: instanceId, expectedRunningSha256: expected, expectedRecommendedSha256: descriptor.sha256,
      }) }));
      if (response.status !== 202) throw Error("Apply rejected: " + await response.text());
      return waitFor(read, status => status.operation?.requestId === requestId &&
        (status.operation.phase === "ready" || status.operation.phase === "failed" || status.operation.phase === "rolledBack"));
    };

    async function nativePage(version: number) {
      const response = await fetch(address + "/__mothership/session", { method: "POST", headers: { "X-Mothership-Relay-Key": key } });
      expect(response.status).toBe(200);
      const { cookie } = await response.json();
      const page = await fetch(address + "/", { headers: { "X-Mothership-Relay-Key": key, "X-Mothership-Dsh-Cookie": cookie } });
      expect(page.headers.get("X-QA-Relay")).toBe(String(version));
      expect(await docker("exec", cont, "cat", "/tmp/qa-launch")).toBe(String(version));
      await new Promise<void>((resolve, reject) => {
        const Client = WebSocket as typeof WebSocket & (new (url: string, options: { headers: Record<string, string> }) => WebSocket);
        const ws = new Client(address.replace("http:", "ws:") + "/api/remote.mux", {
          headers: { "X-Mothership-Relay-Key": key, "X-Mothership-Dsh-Cookie": cookie },
        });
        const timeout = setTimeout(() => { ws.close(); reject(new Error("WS timeout")); }, 5000);
        ws.onopen = () => { clearTimeout(timeout); ws.close(); resolve(); };
        ws.onerror = () => { clearTimeout(timeout); reject(new Error("WS refused")); };
      });
      return page.text();
    }
    expect((await chosen(initial, null)).runningSha256).toBe(initial.sha256);
    await waitFor(diagnostic, value => value.sync === "current");
    expect((await chosen(newer.descriptor, initial.sha256)).runningSha256).toBe(newer.descriptor.sha256);
    expect(await nativePage(1)).toContain("--" + marker + ": 1");
    const unavailable = { ...initial, sha256: "0".repeat(64) };
    expect(await chosen(unavailable, newer.descriptor.sha256)).toMatchObject({
      dsh: "ready", runningSha256: newer.descriptor.sha256, operation: { errorCode: "RELEASE_CHANGED" },
    });
    for (const candidate of [brokenRelay, broken, stalled]) {
      expect(await chosen(candidate.descriptor, newer.descriptor.sha256)).toMatchObject({
        dsh: "ready", runningSha256: newer.descriptor.sha256, selectedSha256: newer.descriptor.sha256,
        operation: { phase: "rolledBack", errorCode: "START_FAILED" },
      });
      expect(await nativePage(1)).toContain("--" + marker + ": 1");
    }
    expect((await chosen(fixed.descriptor, newer.descriptor.sha256)).runningSha256).toBe(fixed.descriptor.sha256);
    expect(await nativePage(2)).toContain("--" + marker + ": 2");
    await waitFor(() => internal("/__mothership/diagnostic").then(r => r.json()), value => value.sync === "current");
    expect(await inspect()).toBe(originalContainer);
    // Interrupt the supervisor after old processes exit and before the candidate can become ready.
    current = interrupted.descriptor.sha256;
    const requestId = crypto.randomUUID();
    const command = { requestId, expectedInstanceId: instanceId, expectedRunningSha256: fixed.descriptor.sha256,
      expectedRecommendedSha256: current, release: interrupted.descriptor };
    const submit = () => fetch(address + "/__mothership/dsh-update", { method: "POST",
      headers: { "X-Mothership-Relay-Key": key }, body: JSON.stringify(command) });
    expect((await submit()).status).toBe(202);
    await waitFor(() => docker("exec", cont, "cat", "/tmp/qa-cutover").catch(() => ""), text => text === "ready");
    expect((await submit()).status).toBe(202);
    expect((await fetch(address + "/__mothership/restart", { method: "POST",
      headers: { "X-Mothership-Relay-Key": key } })).status).toBe(409);
    expect((await diagnostic()).runtimeUpdate.selectedSha256).toBe(fixed.descriptor.sha256);
    current = "unavailable";
    await docker("kill", cont);
    await docker("restart", cont);
    address = "http://" + await docker("port", cont, "3080/tcp");
    await waitFor(() => internal("/__mothership/ready").then(r => r.status).catch(() => 0), status => status === 204);
    expect(await nativePage(2)).toContain("--" + marker + ": 2");
    expect(await (await submit()).json()).toMatchObject({ requestId, phase: "failed", errorCode: "INTERRUPTED" });
    expect(await docker("exec", "-u", "1000", cont, "qa-retained")).toContain("retained");
    expect(await docker("exec", "-u", "1000", cont, "cat", "/data/workspace/test.txt")).toBe("existing");
  } catch (error) {
    if (started) {
      const logs = await docker("logs", cont).catch(() => "");
      console.error(logs);
    }
    throw error;
  } finally {
    if (started) await docker("rm", "-fv", cont);
    await cluster?.stop(true);
    await downloads.stop(true);
  }
}, 240_000);
