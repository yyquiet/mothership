import { prepareHandoff } from "./handoff";
import { expect, test } from "bun:test";
import type { ActiveDevice, LocalBinding } from "@mothership/workbenches";
import { createWorkbench } from "../gateway";

const Client = WebSocket as typeof WebSocket & (new (url: URL, options: { headers: Record<string, string>; protocols?: string[] }) => WebSocket);
const toSocketURL = (origin: URL, path: string) => {
  const url = new URL(path, origin);
  url.protocol = "ws:";
  return url;
};
const binding: LocalBinding = {
  workspaceId: crypto.randomUUID(), organizationId: crypto.randomUUID(), memberId: crypto.randomUUID(),
  userId: crypto.randomUUID(), originId: crypto.randomUUID(), bindingGeneration: 1,
  workbenchName: "ly-mac", membershipGeneration: crypto.randomUUID(), credentialEpoch: crypto.randomUUID(),
};

test("a local-only gateway brokers native DSH HTTP and WebSocket traffic without disclosing login credentials", async () => {
  const platform = new URL("https://console.example.test");
  const actor = { userId: binding.userId, email: "local@example.test", name: "Local", platformAdmin: false };
  const login = { actor, anchor: { id: crypto.randomUUID(), tokenDigest: "fixture" } };
  const runtimeRelease = { format: 1, bootstrapApi: 1, dshVersion: "1.0", bytes: 22, sha256: "a".repeat(64),
    keyId: "b".repeat(64), baseSha256: "c".repeat(64), url: "/downloads/local-workbench/releases/1/runtime.json.gz",
    sequence: 2, signature: "A".repeat(86) } as const;
  const runtime = { api: 1, bootstrapApi: 1, dshVersion: "1.0", keyId: runtimeRelease.keyId, baseSha256: runtimeRelease.baseSha256,
    highestSequence: 1, highestSha256: "d".repeat(64),
    runningSha256: "d".repeat(64), selectedSha256: "d".repeat(64), operation: null };
  let active: ActiveDevice | null = null;
  const commands: unknown[] = [];
  const states: string[] = [];
  let restartStatus = 202;
  let diagnosticHook = () => {};
  let dispatchHook = () => {};
  let verifyHook = () => {};
  const controller = new AbortController();
  let allowed = true, controlTicket = true;
  let delayBinding = false, lookupFailed = false;
  let revokeOnResponse = false;
  const cancelled = Promise.withResolvers<void>();
  const script = Buffer.alloc(12 * 1024 * 1024);
  for (let i = 0; i < script.length; i++) script[i] = i % 251;
  const scripts = new Map([3_600_000, 4_194_304, 4_194_305, 6_512_115, script.length].map(size => [
    size === script.length ? "/attachment" : "/plugins/??ds-bot/client.js&rev=" + size, script.subarray(0, size),
  ]));
  const controlReady = Promise.withResolvers<void>();
  const handoffListener = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const port = handoffListener.port!;
  await handoffListener.stop(true);
  const workbench = createWorkbench({
    identity: { actor: async headers => headers.get("cookie") === "member=fixture" ? actor : null,
      actorSession: async headers => headers.get("cookie") === "member=fixture" ? login : null },
    viewer: async (_request, context) => Response.json({ workbench: context.workbench }),
    appearance: () => ({ name: "示例", preset: "ocean" }),
    platformOrigin: platform, secure: false, domain: "localhost", port, relaySecret: "fixture",
    local: {
      runtimeRelease,
      authorizeControl: async request => {
        if (!controlTicket || request.headers.get("authorization") !== "Bearer fixture") return null;
        controlTicket = false;
        return binding;
      },
      connections: {
        current: id => id === binding.workspaceId ? active : null,
        attach(binding, peer) {
          active = { ...binding, connectionId: crypto.randomUUID(), signal: controller.signal, dshState: "unknown", send: peer.send };
          return active;
        },
        detach: () => { active = null; controller.abort(); },
        heartbeat: async (device, state, _runtime, _signed, direct) => {
          device.dshState = state;
          device.direct = direct;
          controlReady.resolve();
          return true;
        },
      },
      catalog: {
        async bindingCurrent() {
          if (lookupFailed) throw new Error("private-marker");
          if (delayBinding) await Bun.sleep(150);
          return allowed;
        },
        lockLocalTarget: async () => allowed,
        async authorizeRuntime(target, anchor, dispatch) {
          if (!allowed || anchor.tokenDigest !== login.anchor.tokenDigest || target.credentialEpoch !== binding.credentialEpoch) return false;
          if (dispatch) dispatchHook();
          else verifyHook();
          dispatch?.();
          return true;
        } },
    },
  });
  const gateway = workbench.start({ hostname: "127.0.0.1", port });
  const address = new URL("http://127.0.0.1:" + gateway.port);
  const openChannels: WebSocket[] = [];
  const device = new Client(toSocketURL(address, "/api/v1/local-workbenches/control"), {
    headers: { Host: platform.host, Authorization: "Bearer fixture" },
  });
  const browserLogin = new Request(platform, { headers: { Cookie: "member=fixture" } });
  let socket: WebSocket | undefined;
  try {
    device.addEventListener("message", ({ data }) => {
      const input = JSON.parse(String(data));
      if (input.type === "welcome") {
        expect(input.directApi).toBe(2);
        device.send(JSON.stringify({ v: 1, type: "heartbeat", connectionId: input.connectionId,
          directApi: 1, directPort: 41234, dshState: "ready", launcherVersion: "fixture", dshVersion: "fixture" }));
      }
      if (input.type === "runtime") {
        expect(input.bindingGeneration).toBe(binding.bindingGeneration);
        if (input.action === "diagnostic") diagnosticHook();
        else commands.push(input.body ?? input.action);
        const body = input.action === "diagnostic" ? { dsh: states.shift() ?? "ready", runtimeUpdate: runtime } :
          input.action === "update" ? { requestId: input.body.requestId, targetSha256: runtimeRelease.sha256, secret: "hidden" } : {};
        device.send(JSON.stringify({ v: 1, type: "runtime-result", connectionId: input.connectionId, nonce: input.nonce,
          status: input.action === "diagnostic" ? 200 : input.action === "update" ? 202 : restartStatus, body }));
      }
      if (input.type === "cancel" && revokeOnResponse) cancelled.resolve();
      if (input.type !== "open") return;
      const channel = new Client(toSocketURL(address, "/api/v1/local-workbenches/data/" + input.channelId), {
        headers: { Host: platform.host, Authorization: "Bearer " + input.ticket },
      });
      channel.binaryType = "arraybuffer";
      openChannels.push(channel);
      let file: Buffer<ArrayBuffer> | undefined;
      let offset = 0, credit = Infinity;
      channel.addEventListener("message", ({ data }) => {
        if (typeof data !== "string") { channel.send(data); return; }
        const frame = JSON.parse(data);
        if (frame.type === "requestHead") {
          file = scripts.get(frame.pathAndQuery);
          if (file) credit = frame.responseWindow ?? Infinity;
          else expect(frame.pathAndQuery).toBe("/plugins/test");
          expect(frame.headers).toEqual([["accept", "*/*"]]);
        }
        if (frame.type === "requestEnd") {
          if (revokeOnResponse) allowed = false;
          channel.send(JSON.stringify({ type: "responseHead", status: 200, headers: [["Set-Cookie", "dsh=secret"]],
            responseWindow: Number.isFinite(credit) ? credit : undefined }));
          if (!file) {
            channel.send(new TextEncoder().encode("native page"));
            channel.send(JSON.stringify({ type: "responseEnd" }));
          }
        }
        if (file && offset < file.length && (frame.type === "requestEnd" || frame.type === "responseCredit")) {
          if (frame.type === "responseCredit") credit += frame.bytes;
          while (credit > 0 && offset < file.length) {
            const part = file.subarray(offset, offset + Math.min(credit, 64 * 1024));
            channel.send(part);
            offset += part.length;
            credit -= part.length;
          }
          if (offset === file.length) channel.send(JSON.stringify({ type: "responseEnd" }));
        }
        if (frame.type === "wsOpen") {
          expect(frame.pathAndQuery).toBe("/api/remote.mux");
          channel.send(JSON.stringify({ type: "wsReady", selectedProtocol: frame.subprotocols[0] }));
        }
        if (frame.type === "wsMessage" || frame.type === "wsMessageEnd") channel.send(data);
      });
    });
    await controlReady.promise;
    // A legacy port cannot accept the new form. Relay must remain available on the same connection.
    const direct = await workbench.connectLocal(browserLogin, binding, undefined, "local");
    expect(direct.status).toBe(409);
    expect(await direct.json()).toMatchObject({ code: "LOCAL_OPEN_UNAVAILABLE" });
    const issued = await workbench.connectLocal(browserLogin, binding, "/?session=fixture");
    expect(issued.status).toBe(200);
    const { url, input } = await prepareHandoff(address.origin, await issued.json(), platform.origin);
    expect(url.hostname).toBe("l-" + binding.originId + ".localhost");
    const exchange = (target: URL) => fetch(new URL("/_handoff", address), { method: "POST",
      headers: { ...input.headers, Host: target.host, Origin: target.origin }, body: input.body });
    const wrong = new URL(url);
    wrong.hostname = "l-" + crypto.randomUUID() + ".localhost";
    expect((await exchange(wrong)).status).toBe(401);
    const current = (): ActiveDevice => active!;
    current().dshState = "unknown";
    const preparing = await exchange(url);
    expect(preparing.status).toBe(503);
    expect(preparing.headers.get("X-Mothership-Error-Code")).toBe("NOT_READY");
    current().dshState = "ready";
    lookupFailed = true;
    const unavailable = await exchange(url);
    expect(unavailable.status).toBe(503);
    expect(unavailable.headers.get("X-Mothership-Error-Code")).toBe("WORKBENCH_LOOKUP_FAILED");
    expect(await unavailable.text()).not.toContain("private-marker");
    lookupFailed = false;
    const session = await exchange(url);
    expect(session.status).toBe(204);
    expect((await exchange(url)).status).toBe(401);
    expect(JSON.parse(session.headers.get("X-Mothership-Workbench-Context")!)).toEqual({
      workspaceId: binding.workspaceId, originId: binding.originId, organizationId: binding.organizationId, userId: binding.userId,
    });
    const headers = { Host: url.host, Origin: url.origin, Cookie: session.headers.get("Set-Cookie")!.split(";")[0]! };
    const account = await fetch(new URL("/api/v1/workbench/resources/account", address), { headers });
    const appearance = new URL("/api/v1/workbench/appearance", address);
    expect((await (await fetch(appearance, { headers })).json()).data).toEqual({ name: "示例", preset: "ocean" });
    appearance.searchParams.set("visualTheme", "1");
    expect((await (await fetch(appearance, { headers })).json()).data).toEqual({ brand: { name: "示例", preset: "ocean" }, visualTheme: null });
    expect((await fetch(appearance, { headers: { Host: url.host } })).status).toBe(401);
    expect(account.status).toBe(200);
    expect((await account.json()).data).toEqual({ workbench: { source: "local", name: "ly-mac" } });
    const bound = { ...headers, "Content-Type": "application/json",
      "X-Mothership-Resource-Binding": account.headers.get("X-Mothership-Resource-Binding")! };
    const update = (body?: unknown, overrides = {}) => fetch(new URL("/api/v1/workbench/dsh-update", address), {
      headers: { ...bound, ...overrides }, method: body ? "POST" : "GET", body: body ? JSON.stringify(body) : undefined });
    const confirm = { requestId: crypto.randomUUID(), expectedInstanceId: binding.originId,
      expectedRunningSha256: runtime.runningSha256, expectedRecommendedSha256: runtimeRelease.sha256 };
    const restart = () => fetch(new URL("/api/v1/workbench/restart", address), { method: "POST", headers: bound });
    expect((await restart()).status).toBe(409);
    expect((await (await update()).json()).data).toBeNull();
    expect((await update(confirm)).status).toBe(404);
    current().runtimeApi = 1;
    expect((await (await update()).json()).data).toMatchObject({ workspaceId: binding.workspaceId, instanceId: binding.originId, compatible: true });
    expect((await update(confirm, { Origin: platform.origin })).status).toBe(403);
    expect((await update(confirm, { "X-Mothership-Resource-Binding": "stale" })).status).toBe(401);
    expect((await update({ ...confirm, release: runtimeRelease })).status).toBe(422);
    expect((await update({ ...confirm, expectedInstanceId: crypto.randomUUID() })).status).toBe(409);
    for (const sequence of [2, 3]) {
      runtime.highestSequence = sequence;
      expect((await (await update()).json()).data).toMatchObject({ compatible: false, lastError: "RELEASE_CHANGED" });
      const stale = await update(confirm);
      expect(stale.status).toBe(409);
      expect(await stale.json()).toMatchObject({ error: { code: "RELEASE_CHANGED" } });
    }
    runtime.highestSequence = 1;
    for (const key of ["keyId", "baseSha256"] as const) {
      runtime[key] = "0".repeat(64);
      expect((await (await update()).json()).data.compatible).toBe(false);
      const denied = await update(confirm);
      expect(denied.status).toBe(409);
      expect(await denied.json()).toMatchObject({ error: { code: "INCOMPATIBLE_BASE" }, requestId: denied.headers.get("X-Request-Id") });
      runtime[key] = runtimeRelease[key];
    }
    diagnosticHook = () => { allowed = false; };
    expect((await update(confirm)).status).toBe(401);
    allowed = true;
    const previous = current();
    diagnosticHook = () => {};
    verifyHook = () => { active = { ...previous, connectionId: crypto.randomUUID() }; };
    dispatchHook = verifyHook;
    const offline = await update();
    expect(offline.status).toBe(503);
    expect(await offline.json()).toMatchObject({ error: { code: "RELAY_UNREACHABLE" } });
    active = previous;
    dispatchHook = () => {};
    const changed = await update(confirm);
    expect(changed.status).toBe(503);
    expect(await changed.json()).toMatchObject({ error: { code: "RELAY_UNREACHABLE" } });
    active = previous;
    verifyHook = () => {};
    expect(commands).toEqual([]);
    const accepted = await update(confirm);
    expect(accepted.status).toBe(202);
    expect((await accepted.json()).data).toEqual({ requestId: confirm.requestId, targetSha256: runtimeRelease.sha256 });
    expect(commands).toEqual([{ ...confirm, release: runtimeRelease }]);
    current().runtimeSigned = false;
    expect((await (await update()).json()).data).toBeNull();
    restartStatus = 409;
    expect((await restart()).status).toBe(409);
    restartStatus = 202;
    verifyHook = () => { active = { ...previous, connectionId: crypto.randomUUID() }; };
    const before = commands.length;
    const lost = await restart();
    expect(lost.status).toBe(503);
    expect(await lost.json()).toMatchObject({ error: { code: "RESULT_UNKNOWN" } });
    expect(commands.slice(before)).toEqual(["restart"]);
    active = previous;
    verifyHook = () => {};
    states.push("failed", "starting", "ready");
    expect((await restart()).status).toBe(503);
    expect((await restart()).ok).toBe(true);
    expect(states).toEqual([]);
    expect(commands.at(-1)).toBe("restart");
    const anonymous = await fetch(new URL("/api/v1/workbench/resources/account", address), { headers: { Host: url.host } });
    expect(anonymous.status).toBe(401);
    for (const path of ["/_mothership/resources/account", "/api/v1/workbench/unknown", "/api/v1/%77orkbench/unknown"]) {
      const retired = await fetch(new URL(path, address), { headers });
      expect(retired.status).toBe(404);
      expect(await retired.json()).toMatchObject({ error: { code: expect.any(String) } });
    }
    const page = await fetch(new URL("/plugins/test", address), { headers });
    expect(page.headers.get("Set-Cookie")).toBeNull();
    expect(await page.text()).toBe("native page");
    delayBinding = true;
    await Promise.all([...scripts].map(async ([path, expected]) => {
      const response = await fetch(new URL(path, address), { headers });
      expect(response.status).toBe(200);
      expect(expected.equals(await response.bytes())).toBe(true);
    }));
    delayBinding = false;
    revokeOnResponse = true;
    const deniedScript = await fetch(new URL("/attachment", address), { headers });
    expect(deniedScript.status).toBe(401);
    await cancelled.promise;
    revokeOnResponse = false;
    allowed = true;
    expect((await fetch(new URL("/%5f%5fmothership/session", address), { headers })).status).toBe(404);
    socket = new Client(toSocketURL(address, "/api/remote.mux"), { protocols: ["fixture"], headers });
    socket.binaryType = "arraybuffer";
    const frames = ["", new Uint8Array(), "文字", new Uint8Array([1, 2, 3]), "x".repeat(150_000)] as const;
    const client = socket;
    const echoed = Promise.withResolvers<void>();
    let index = 0;
    client.addEventListener("open", () => { expect(client.protocol).toBe("fixture"); client.send(frames[0]); });
    client.addEventListener("message", ({ data }) => {
      const expected = frames[index++];
      expect(typeof data === "string" ? data : new Uint8Array(data)).toEqual(expected!);
      const next = frames[index];
      if (next !== undefined) client.send(next);
      else echoed.resolve();
    });
    client.addEventListener("error", () => echoed.reject(new Error("Native socket failed")), { once: true });
    await echoed.promise;
    const closed = Promise.withResolvers<void>();
    socket.addEventListener("close", () => closed.resolve(), { once: true });
    allowed = false;
    controller.abort();
    await closed.promise;
    expect((await fetch(new URL("/plugins/test", address), { headers })).status).toBe(401);
  } finally {
    socket?.close();
    for (const channel of openChannels) channel.close();
    device.close();
    await gateway.stop();
  }
});
