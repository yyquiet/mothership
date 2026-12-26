import { prepareHandoff } from "./handoff";
import { expect, test } from "bun:test";
import { createDshResourceViewer, type DshViewerContext } from "@mothership/dsh-integration";
import { createWorkbench } from "../gateway";
import { dshResourceBindingHeader, dshWorkbenchAppearancePath, dshWorkbenchRestartPath, dshWorkbenchUpdatePath } from "@mothership/dsh-integration/contracts";

/** Uses real HTTP handoff cookies while keeping the external Cluster behind a local fixture. */
async function fixture(viewer?: (request: Request, context: DshViewerContext) => Promise<Response>, restartDsh?: () => Promise<Response>,
  cloudRelease?: NonNullable<Parameters<typeof createWorkbench>[0]["cloudRelease"]>,
  appearance?: Parameters<typeof createWorkbench>[0]["appearance"],
  runtime?: { operation: unknown; handle: (request: Request) => Response }) {
  const workspaceId = crypto.randomUUID(), organizationId = crypto.randomUUID(), memberId = crypto.randomUUID();
  let revoked = false, identityDown = false, restarting = false, instanceId = crypto.randomUUID();
  const cluster = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    if (new URL(request.url).pathname.endsWith("/__mothership/ready")) return new Response(null, { status: 204 });
    if (new URL(request.url).pathname.endsWith("/__mothership/restart") && request.method === "POST" && restartDsh) return restartDsh();
    if (new URL(request.url).pathname.endsWith("/__mothership/diagnostic") && cloudRelease)
      return Response.json({ dsh: "ready", runtimeUpdate: { api: 1, bootstrapApi: 1, dshVersion: "1.0.0",
        runningSha256: "a".repeat(64), selectedSha256: "a".repeat(64), operation: runtime?.operation ?? null } });
    if (new URL(request.url).pathname.endsWith("/__mothership/dsh-update") && cloudRelease)
      return request.json().then(({ requestId }) =>
        Response.json({ requestId, targetSha256: cloudRelease.descriptor.sha256 }, { status: 202 }));
    if (runtime) return runtime.handle(request);
    // Resource viewing must not wait for an upstream DSH login exchange.
    return new Response("DSH session unavailable", { status: 503 });
  } });
  const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const port = probe.port!;
  await probe.stop(true);
  const workbench = createWorkbench({ platformOrigin: new URL("http://localhost"),
    identity: { actor: async headers => {
      if (identityDown) throw new Error("identity backend unavailable");
      return revoked || headers.get("cookie") !== "identity=original" ? null :
        { userId: "original", name: "原始账号", email: "original@example.test", platformAdmin: false };
    } },
    workspaces: {
      ownedTarget: async (actor, org, workspace) => !restarting && actor.userId === "original" && org === organizationId && workspace === workspaceId ?
        { instanceId, providerId: "native", memberId, expiresAt: new Date(Date.now() + 60_000) } : null,
      ownedConnection: async (actor, org, workspace) => actor.userId === "original" && org === organizationId && workspace === workspaceId ?
        { target: restarting ? null : { instanceId, providerId: "native", memberId, expiresAt: new Date(Date.now() + 60_000) } } : null,
      adminTarget: async () => { throw new Error("Not used"); },
    },
    cluster: { url: cluster.url, key: "cluster-private" }, port, domain: "localhost", secure: false,
    relaySecret: "resource-viewer-browser-test", viewer, cloudRelease, appearance,
  });
  const server = workbench.start({ hostname: "127.0.0.1", port });
  const connect = await workbench.plugin.handle(new Request(`http://localhost/api/organizations/${organizationId}/sandboxes/${workspaceId}/connect`, {
    method: "POST", headers: { Cookie: "identity=original" },
  }));
  const url = `http://127.0.0.1:${port}`;
  const { url: handoff, input, html } = await prepareHandoff(url, await connect.json());
  const headers = { Host: handoff.host, Origin: handoff.origin };
  const exchange = await fetch(url + "/_handoff", input);
  const cookie = exchange.headers.get("set-cookie")!.split(";")[0]!;
  return {
    workspaceId, organizationId, memberId, html, selector: input.body,
    request: (path = "/api/v1/workbench/resources/catalog", extra?: RequestInit) => fetch(url + path,
      { ...extra, headers: { ...headers, Cookie: cookie, ...extra?.headers } }),
    revoke: () => { revoked = true; },
    identityUnavailable: () => { identityDown = true; },
    replaceInstance: () => { instanceId = crypto.randomUUID(); },
    restart: () => { restarting = true; },
    handoffContext: JSON.parse(exchange.headers.get("X-Mothership-Workbench-Context")!),
    async [Symbol.asyncDispose]() { await server.stop(); await cluster.stop(true); },
  };
}

test("handoff renders stable errors and ignores URL fragments even with an active session", async () => {
  await using app = await fixture();
  const page = await app.request("/_handoff?lang=en&returnTo=//other.test");
  expect(page.headers.get("cache-control")).toBe("no-store");
  expect(page.headers.get("referrer-policy")).toBe("no-referrer");
  expect(page.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
  const denied = await app.request("/_handoff", { method: "POST", headers: { Origin: "https://other.test" }, body: "a".repeat(32) });
  expect(denied.status).toBe(403);
  expect(denied.headers.get("X-Mothership-Error-Code")).toBe("INVALID_ORIGIN");
  expect(page.status).toBe(401);
  expect(page.headers.get("X-Mothership-Error-Code")).toBe("WORKBENCH_HANDOFF_REQUIRED");
  const expired = await app.request("/_handoff", { method: "POST", headers: { Origin: "http://localhost" },
    body: new URLSearchParams({ ticket: "x".repeat(32) }) });
  expect(expired.status).toBe(401);
  expect(expired.headers.get("X-Mothership-Error-Code")).toBe("WORKBENCH_HANDOFF_EXPIRED");
  const html = await page.text(), expiredHtml = await expired.text();
  for (const [source, lang, expected] of [
    [html, "zh", "无法通过此链接登录"], [html, "en", "You can’t sign in with this link"],
    [expiredHtml, "zh", "本次打开请求已失效"], [expiredHtml, "en", "This request is no longer valid"],
  ] as const) {
    const state = { textContent: "" };
    const render = new Function("location", "history", "document", "fetch", source.match(/<script>([\s\S]+?)<\/script>/)![1]!);
    let posted = false;
    render({ search: "?lang=" + lang, pathname: "/_handoff" }, { replaceState() {} },
      { documentElement: {}, getElementById: () => state }, () => { posted = true; });
    expect(posted).toBe(false);
    expect(state.textContent).toContain(expected);
  }
  expect(html).not.toContain("location.hash");
  expect(await (await app.request("/_handoff?lang=zh")).text()).toBe(html);
  const script = app.html.match(/<script>([\s\S]+?)<\/script>/)![1]!;
  const run = new Function("location", "history", "document", "fetch", "sessionStorage", script);
  for (const [lang, code, expected] of [
    ["en", "NOT_READY", "not ready"], ["zh", "WORKBENCH_LOOKUP_FAILED", "无法查询"],
    ["en", "WORKBENCH_PENDING_LIMIT", "Too many"], ["zh", "WORKBENCH_HANDOFF_EXPIRED", "已失效"],
    ["other", "UNKNOWN", "无法连接"], ["en", "", "Connecting"], ["zh", "", "正在连接"],
  ] as const) {
    const state = { textContent: "" }, document = { documentElement: { lang: "" }, getElementById: () => state };
    const storage = new Map<string, string>();
    let path = "", destination = "", posted: unknown;
    run({ search: "?lang=" + lang, hash: "#ticket", pathname: "/_handoff", replace: (url: string) => { destination = url; } },
      { replaceState: (_: unknown, title: string, url: string) => { path = url; } }, document,
      (url: string, options: RequestInit) => {
        posted = { path, url, ...options };
        return code ? new Response("private-marker", { status: 503, headers: { "X-Mothership-Error-Code": code } })
          : new Response(null, { status: 204, headers: { "X-Mothership-Workbench-Context": "{}" } });
      }, { setItem: storage.set.bind(storage) });
    await Promise.resolve();
    expect(posted).toEqual({ path: "/_handoff", url: "/_handoff", method: "POST", body: app.selector, redirect: "error" });
    expect(document.documentElement.lang).toBe(lang === "en" ? "en" : "zh-CN");
    expect(state.textContent).toContain(expected);
    expect(destination).toBe(code ? "" : "/");
    expect(storage.get("mothership:handoff-language")).toBe(code ? undefined : lang);
  }
});

test("cloud appearance uses handoff ownership and only publishes the selected brand", async () => {
  let selected = { name: "示例" };
  await using app = await fixture(undefined, undefined, undefined, () => selected);
  const read = (extra?: RequestInit) => app.request(dshWorkbenchAppearancePath, extra);
  expect((await read({ method: "POST" })).status).toBe(405);
  expect((await read({ headers: { Cookie: "" } })).status).toBe(401);
  const response = await read();
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual({ requestId: response.headers.get("X-Request-Id"), data: selected });
  selected = Object.assign({ name: "示例" }, { secret: "private" });
  expect((await (await read()).json()).data).toEqual(null);
  app.revoke();
  expect((await read()).status).toBe(401);
});

test("resource queries use the handoff identity and do not require DSH relay authentication", async () => {
  await using app = await fixture(async (_, context) => Response.json(context));
  const response = await app.request();
  expect(response.status).toBe(200);
  const envelope = await response.json();
  expect(envelope.requestId).toBeTruthy();
  expect(envelope.requestId).toBe(response.headers.get("X-Request-Id"));
  expect(envelope.data).toMatchObject({ actor: { userId: "original" }, workspaceId: app.workspaceId,
    scope: { organizationId: app.organizationId, memberId: app.memberId } });
  expect((await (await app.request("/api/v1/workbench/resources/account")).json()).data.workbench).toEqual({ source: "cloud", name: "云端工作台" });
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.get("set-cookie")).toBeNull();
  const forged = await app.request(undefined, { headers: { Cookie: "identity=another-account", Authorization: "Bearer sandbox-runtime" } });
  expect(forged.status).toBe(401);
  expect(await forged.json()).toMatchObject({ requestId: forged.headers.get("X-Request-Id"), error: { code: expect.any(String) } });
});

test("native update checks require the exact live workbench binding even if DSH login is unavailable", async () => {
  const digest = "f".repeat(64);
  await using app = await fixture(async () => Response.json({}), undefined, {
    consoleOrigin: "http://localhost", descriptor: { format: 1, bootstrapApi: 1, dshVersion: "1.0.0", sha256: digest, bytes: 42 },
  });
  const tag = (await app.request("/api/v1/workbench/resources/account")).headers.get(dshResourceBindingHeader)!;
  expect((await app.request(dshWorkbenchUpdatePath)).status).toBe(401);
  const update = () => app.request(dshWorkbenchUpdatePath, { headers: { [dshResourceBindingHeader]: tag } });
  const response = await update();
  expect(response.headers.get(dshResourceBindingHeader)).toBe(tag);
  const { data } = await response.json();
  expect(data).toMatchObject({ compatible: true, recommendedSha256: digest });
  const requestId = crypto.randomUUID();
  const accepted = await app.request(dshWorkbenchUpdatePath, {
    method: "POST", headers: { [dshResourceBindingHeader]: tag, "Content-Type": "application/json" },
    body: JSON.stringify({ requestId, expectedInstanceId: data.instanceId, expectedRunningSha256: data.runningSha256,
      expectedRecommendedSha256: digest }),
  });
  expect(accepted.status).toBe(202);
  expect(accepted.headers.get(dshResourceBindingHeader)).toBe(tag);
  const trace = accepted.headers.get("X-Request-Id");
  expect(trace).toBeTruthy();
  expect(trace).not.toBe(requestId);
  expect(await accepted.json()).toEqual({ requestId: trace, data: { requestId, targetSha256: digest } });
  app.replaceInstance();
  expect((await update()).status).toBe(401);
});

test("cookies acquired during preparation expire once at cutover and stale writes are never replayed", async () => {
  const digest = "f".repeat(64), old = "a".repeat(64);
  let cookie = "dsh-auth-fixture=before", logins = 0, writes = 0;
  const runtime = {
    operation: { requestId: crypto.randomUUID(), targetSha256: digest, phase: "preparing", errorCode: null as string | null },
    handle(request: Request) {
      if (new URL(request.url).pathname.endsWith("/__mothership/session")) {
        logins++;
        return Response.json({ cookie });
      }
      writes++;
      return new Response(null, { status: request.headers.get("X-Mothership-DSH-Cookie") === cookie ? 204 : 401 });
    },
  };
  await using app = await fixture(async () => Response.json({}), undefined, {
    consoleOrigin: "http://localhost", descriptor: { format: 1, bootstrapApi: 1, dshVersion: "1.0.0", sha256: digest, bytes: 42 },
  }, undefined, runtime);
  const binding = (await app.request("/api/v1/workbench/resources/account")).headers.get(dshResourceBindingHeader)!;
  const headers = { [dshResourceBindingHeader]: binding, "Content-Type": "application/json" };
  const status = async () => (await (await app.request(dshWorkbenchUpdatePath, { headers })).json()).data;
  const write = () => app.request("/native", { method: "POST" });
  const { instanceId } = await status();
  expect((await app.request(dshWorkbenchUpdatePath, { method: "POST", headers, body: JSON.stringify({
    requestId: runtime.operation.requestId, expectedInstanceId: instanceId,
    expectedRunningSha256: old, expectedRecommendedSha256: digest,
  }) })).status).toBe(202);
  expect((await write()).status).toBe(204);
  cookie = "dsh-auth-fixture=after";
  runtime.operation.phase = "rolledBack";
  runtime.operation.errorCode = "START_FAILED";
  expect((await status()).operation.phase).toBe("rolledBack");
  expect((await write()).status).toBe(204);
  await status();
  expect((await write()).status).toBe(204);
  expect(logins).toBe(2);
  cookie = "dsh-auth-fixture=another-replica";
  expect((await write()).status).toBe(401);
  expect(writes).toBe(4);
  expect((await write()).status).toBe(204);
  expect(logins).toBe(3);
});

test("a reserved viewer path is never forwarded when the viewer is not configured", async () => {
  await using app = await fixture();
  expect((await app.request()).status).toBe(404);
  for (const path of ["/api/v1/workbench", "/api/v1/workbench/unknown", "/api/v1/workbench%2Funknown",
    "/_mothership", "/_mothership/resources/catalog", "/_mothership/connection", "/%5Fmothership/connection"]) {
    const rejected = await app.request(path);
    expect(rejected.status).toBe(404);
    expect(await rejected.json()).toMatchObject({ requestId: rejected.headers.get("X-Request-Id"), error: { code: expect.any(String) } });
  }
});

test("member restart requires the current same-origin owner and instance, coalesces concurrent clicks and releases failures", async () => {
  let calls = 0;
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await using app = await fixture(async () => Response.json({}), async () => {
    calls++;
    entered.resolve();
    await release.promise;
    return new Response(null, { status: calls === 1 ? 502 : calls === 2 ? 422 : 202 });
  });
  const path = dshWorkbenchRestartPath;
  const tag = (await app.request("/api/v1/workbench/resources/account")).headers.get(dshResourceBindingHeader)!;
  const submit = (headers: Record<string, string> = {}) => app.request(path, {
    method: "POST", headers: { [dshResourceBindingHeader]: tag, ...headers },
  });
  expect((await app.request(path)).status).toBe(405);
  expect((await app.request(path, { method: "POST" })).status).toBe(401);
  const denied = await submit({ Origin: "https://elsewhere.test" });
  expect(denied.status).toBe(403);
  expect(await denied.json()).toMatchObject({ requestId: denied.headers.get("X-Request-Id"), error: { code: expect.any(String) } });
  expect((await submit({ Cookie: "mothership-workbench=foreign" })).status).toBe(401);
  expect(calls).toBe(0);
  const first = submit();
  await entered.promise;
  try {
    expect((await submit()).status).toBe(409);
    expect(calls).toBe(1);
  } finally { release.resolve(); }
  const unknown = await first;
  expect(unknown.status).toBe(503);
  expect(await unknown.json()).toMatchObject({ requestId: unknown.headers.get("X-Request-Id"), error: { code: "RESULT_UNKNOWN" } });
  expect(calls).toBe(1);
  const rejected = await submit();
  expect(rejected.status).toBe(503);
  expect(await rejected.json()).toMatchObject({ requestId: rejected.headers.get("X-Request-Id"), error: { code: "WORKBENCH_RESTART_REJECTED" } });
  const restarted = await submit();
  expect(restarted.status).toBe(200);
  expect(restarted.headers.get(dshResourceBindingHeader)).toBe(tag);
  expect(await restarted.json()).toEqual({ data: null, requestId: restarted.headers.get("X-Request-Id") });
  app.replaceInstance();
  expect((await submit()).status).toBe(401);
  app.revoke();
  expect((await submit()).status).toBe(401);
  expect(calls).toBe(3);
});

test("a transport error after sending restart keeps the original binding and never replays the command", async () => {
  let calls = 0;
  await using app = await fixture(async () => Response.json({}), async () => {
    calls++;
    // The gateway uses redirect: "error". Reject fetch after the fixture receives the POST.
    return new Response(null, { status: 307, headers: { Location: "/unexpected" } });
  });
  const tag = (await app.request("/api/v1/workbench/resources/account")).headers.get(dshResourceBindingHeader)!;
  const response = await app.request(dshWorkbenchRestartPath, { method: "POST", headers: { [dshResourceBindingHeader]: tag } });
  expect(response.status).toBe(503);
  expect(response.headers.get(dshResourceBindingHeader)).toBe(tag);
  expect(await response.json()).toMatchObject({ requestId: response.headers.get("X-Request-Id"), error: { code: "RESULT_UNKNOWN" } });
  expect(calls).toBe(1);
});

test("resource preference mutations require a same-origin request bound to the original workspace view", async () => {
  await using app = await fixture(async (_, context) => Response.json(context));
  const binding = (await (await app.request()).json()).data.binding;
  expect(typeof binding).toBe("string");
  const path = `/api/v1/workbench/resources/items/${crypto.randomUUID()}/preference`;
  const options = { method: "PATCH", body: JSON.stringify({ enabled: false, revision: 0 }),
    headers: { "Content-Type": "application/json", "X-Mothership-Resource-Binding": binding } };
  expect((await app.request(path, { ...options, headers: { ...options.headers, Origin: "https://other.test" } })).status).toBe(403);
  expect((await app.request(path, { ...options, headers: { "Content-Type": "application/json" } })).status).toBe(401);
  expect((await app.request(path, options)).status).toBe(200);
  app.replaceInstance();
  expect((await app.request(path, options)).status).toBe(401);
});

test("a viewer token parameter reaches viewer validation and returns safe uncached JSON", async () => {
  const unexpected = async (): Promise<never> => { throw new Error("invalid queries must not access resource data"); };
  const viewer = createDshResourceViewer({
    identity: { directory: { account: unexpected, member: unexpected } },
    models: { workspaceCatalog: unexpected, personalUsage: unexpected },
    skills: { current: unexpected, previewVersion: unexpected },
    mcp: { current: unexpected },
    agents: { roster: unexpected },
  });
  await using app = await fixture(viewer);
  const response = await app.request("/api/v1/workbench/resources/catalog?token=fixture-token");
  expect(response.status).toBe(422);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.get("content-type")).toContain("application/json");
  expect(await response.json()).toMatchObject({ error: { message: "资源查看参数无效" } });
  expect((await app.request("/?token=fixture-token")).status).toBe(404);
});

test.each([["revoke", "catalog"], ["replaceInstance", "catalog"], ["revoke", "usage"]] as const)("%s discards a late %s result", async (action, section) => {
  let release!: () => void, started!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const entered = new Promise<void>(resolve => { started = resolve; });
  await using app = await fixture(async () => { started(); await pending; return Response.json({ private: "old-result" }); });
  const response = app.request(`/api/v1/workbench/resources/${section}`);
  await entered;
  app[action]();
  release();
  const result = await response;
  expect(result.status).toBe(401);
  expect(await result.text()).not.toContain("old-result");
});

test.skipIf(!process.env.MOTHERSHIP_TEST_DSH_SLOW_HTTP)("slow usage keeps its HTTP response open beyond thirty seconds", async () => {
  const delayMs = 35_000;
  await using app = await fixture(async request => {
    await Bun.sleep(delayMs);
    return Response.json({ path: new URL(request.url).pathname });
  });
  const usagePath = "/api/v1/workbench/resources/usage";
  // Idle eviction is scheduled by Bun; a short-lived control request has no exact disconnect deadline.
  const usage = await app.request(usagePath);
  expect(usage.status).toBe(200);
  expect((await usage.json()).data).toEqual({ path: usagePath });
}, 45_000);

test("viewer exceptions do not disclose upstream addresses or credentials", async () => {
  await using app = await fixture(async () => { throw new Error("https://private.internal?token=secret"); });
  const response = await app.request();
  expect(response.status).toBe(503);
  const text = await response.text();
  expect(text).not.toContain("private.internal");
  expect(text).not.toContain("secret");
});

test("the viewer preserves relay transport failure semantics when identity lookup is unavailable", async () => {
  await using app = await fixture(async () => Response.json({ resources: [] }));
  app.identityUnavailable();
  expect((await app.request("/")).status).toBe(502);
  expect((await app.request()).status).toBe(503);
});

test("connection recovery probes use the original workbench identity without exposing credentials", async () => {
  await using app = await fixture();
  const response = await app.request("/api/v1/workbench/connection");
  expect(response.status).toBe(200);
  expect((await response.json()).data).toEqual({ userId: "original", organizationId: app.organizationId, workspaceId: app.workspaceId });
  expect(app.handoffContext).toEqual({ userId: "original", organizationId: app.organizationId, workspaceId: app.workspaceId });
  expect(response.headers.get("cache-control")).toBe("no-store");
  app.revoke();
  expect((await app.request("/api/v1/workbench/connection")).status).toBe(401);
});

test("an authorized workspace restarting is retryable instead of revoking the browser handoff", async () => {
  await using app = await fixture(async () => Response.json({}));
  const paths = ["/api/v1/workbench/connection", dshWorkbenchAppearancePath, "/api/v1/workbench/resources/account"];
  app.restart();
  for (const path of paths) {
    const response = await app.request(path);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ requestId: response.headers.get("X-Request-Id"), error: { code: "NOT_READY" } });
  }
  app.revoke();
  for (const path of paths) expect((await app.request(path)).status).toBe(401);
});

test.each(["restart", "replaceInstance", "revoke"] as const)("%s discards in-flight appearance and account data", async action => {
  for (const path of [dshWorkbenchAppearancePath, "/api/v1/workbench/resources/account"]) {
    const started = Promise.withResolvers<void>();
    const pending = Promise.withResolvers<void>();
    const read = async () => {
      started.resolve();
      await pending.promise;
      return { name: "old-result" };
    };
    await using app = await fixture(async () => Response.json(await read()), undefined, undefined, read);
    const response = app.request(path);
    await started.promise;
    app[action]();
    pending.resolve();
    const result = await response;
    expect(result.status).toBe(action === "restart" ? 503 : 401);
    expect(await result.text()).not.toContain("old-result");
  }
});

test("connection recovery treats an unavailable identity backend as retryable", async () => {
  await using app = await fixture();
  app.identityUnavailable();
  const response = await app.request("/api/v1/workbench/connection");
  expect(response.status).toBe(503);
  expect(await response.json()).toMatchObject({ requestId: response.headers.get("X-Request-Id"), error: { code: "WORKBENCH_LOOKUP_FAILED" } });
});
