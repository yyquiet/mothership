import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { PluginWorkspaceIdentity } from "@mothership/plugins/contracts";
import type { ServerWebSocket } from "bun";
import { Elysia, t } from "elysia";
import { dshPluginAuthorMethod, dshPluginInstallMethod, dshResourceBindingHeader, dshResourceViewerPath, dshUsageRequestTimeoutMs, dshWorkbenchConnectionPath, dshWorkbenchContextKey, dshWorkbenchRestartPath, workbenchReturnPath } from "@mothership/dsh-integration/contracts";
import type { DshViewerContext } from "@mothership/dsh-integration";
import { IdentityError, type Actor, type createIdentityModule } from "@mothership/identity";
import type { ResourceScope } from "@mothership/publications";
import { relayKey, WorkspaceError, type createSandboxesModule } from "@mothership/sandboxes";
import type { PluginBrowserHandler, PluginUploadProof } from "@mothership/plugins";
import { pluginBinding, readPluginEnvelope } from "./plugin-author";
import { pluginBrowserBindingHeader, pluginBrowserPath } from "@mothership/plugins/contracts";
import { createWorkbenchSessions } from "./sessions";

type Identity = Pick<ReturnType<typeof createIdentityModule>, "actor"> & Partial<Pick<ReturnType<typeof createIdentityModule>, "actorSession" | "lockWorkbenchMemberSession">>;
type Workspaces = Pick<ReturnType<typeof createSandboxesModule>["service"], "ownedTarget" | "adminTarget"> &
  Partial<Pick<ReturnType<typeof createSandboxesModule>["service"], "lockWorkbenchTarget" | "ownedConnection">>;
type Target = NonNullable<Awaited<ReturnType<Workspaces["ownedTarget"]>>>;
type Socket = { upstream: WebSocket; verify(): Promise<boolean>; socket?: ServerWebSocket<Socket>; busy?: boolean };
// Match native DSH's ws message budget so history snapshots survive every proxy hop.
const limit = 100 * 1024 * 1024;
const sessionCookie = "mothership-workbench";
const id = t.String({ format: "uuid" });

/** Browser-only queries receive identity proven by the original handoff, never runtime credentials. */
export type WorkbenchResourceViewer = (request: Request, context: DshViewerContext) => Promise<Response>;

/** Keeps personal resource responses out of shared caches and hides transport internals. */
function viewerResponse(response: Response) {
  const headers = new Headers(response.headers);
  headers.delete("set-cookie");
  headers.set("Cache-Control", "no-store");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "no-referrer");
  return new Response(response.body, { status: response.status, headers });
}

const viewerError = (status: number, error: string) => viewerResponse(Response.json({ error }, { status }));

/** Creates the authenticated browser handoff and a separately hosted DSH gateway. */
export function createWorkbench(options: {
  identity: Identity; workspaces: Workspaces; cluster: { url: URL; key: string };
  domain: string; port: number; secure: boolean; relaySecret: string;
  viewer?: WorkbenchResourceViewer;
  plugins?: {
    browser: PluginBrowserHandler;
    actorSession: ReturnType<typeof createIdentityModule>["actorSession"];
    lockMemberSession: ReturnType<typeof createIdentityModule>["lockWorkbenchMemberSession"];
    lockTarget: ReturnType<typeof createSandboxesModule>["service"]["lockWorkbenchTarget"];
  };
}) {
  const { identity, workspaces, cluster, domain, port, secure } = options;
  const sessions = createWorkbenchSessions();
  const opened = new Set<Socket>();
  const restarting = new Set<string>();
  const dshCookies = new Map<string, { instance: string; cookie: string; expires: number }>();
  const external = (workspaceId: string) => new URL(`${secure ? "https" : "http"}://${workspaceId}.${domain}${port ? ":" + port : ""}`);
  const workspacePath = "/api/organizations/:organizationId/sandboxes/:id";
  const params = t.Object({ organizationId: id, id });
  const requireActor = async (request: Request) => {
    const actor = await identity.actor(request.headers);
    if (!actor) throw new WorkspaceError(401, "Sign in required");
    return actor;
  };
  const sendRelay = (target: Target, path: string, method: string, timeout: number) => fetch(upstreamUrl(target, path), {
    headers: clusterHeaders(target), method, redirect: "error", signal: AbortSignal.timeout(timeout),
  });
  /** Serialize member requests through native readiness so another tab cannot interrupt the new Host during startup. */
  async function restartDsh(target: Target) {
    const busy = () => viewerError(409, "DSH 正在重启，请稍候。");
    if (restarting.has(target.instanceId)) return busy();
    restarting.add(target.instanceId);
    try {
      const response = await sendRelay(target, "/__mothership/restart", "POST", 15_000);
      if (response.status === 409) return busy();
      if (response.status !== 202) return viewerError(503, "无法重启 DSH，请检查工作台连接。");
      // The sandbox id survives a process restart, but the old native Web login may no longer work.
      for (const [ticket, entry] of dshCookies) if (entry.instance === target.instanceId) dshCookies.delete(ticket);
      const deadline = Date.now() + 30_000;
      do {
        const ready = await sendRelay(target, "/__mothership/ready", "GET", 3000).catch(() => null);
        if (ready?.status === 204) return new Response(null, { status: 204 });
        await Bun.sleep(500);
      } while (Date.now() < deadline);
      return viewerError(504, "已发起重启，DSH 尚未就绪。请稍后重新连接工作台。");
    } catch {
      return viewerError(503, "未能确认 DSH 重启结果，请重新连接工作台查看。");
    } finally {
      restarting.delete(target.instanceId);
    }
  }
  const plugin = new Elysia({ name: "mothership.workbench" })
    .onError(({ error, status }) => {
      if (error instanceof WorkspaceError || error instanceof IdentityError) return status(error.status, { error: error.message, ...(error instanceof IdentityError && error.code ? { code: error.code } : {}) });
    })
    .get(workspacePath + "/diagnostic", async ({ request, params }) => {
      const { workspace, target } = await workspaces.adminTarget(await requireActor(request), params.organizationId, params.id);
      if (!target) return { workspace, dsh: "unavailable" };
      try {
        const response = await sendRelay(target, "/__mothership/diagnostic", "GET", 12_000);
        if (response.ok) {
          const result: unknown = await response.json();
          if (result && typeof result === "object" && "dsh" in result &&
            ["ready", "failed", "starting"].some((state) => state === result.dsh)) {
            return { workspace, dsh: result.dsh };
          }
        }
      } catch { /* The separate Cluster state remains available when the relay is unreachable. */ }
      return { workspace, dsh: "unavailable" };
    }, { params })
    .post(workspacePath + "/connect",
    async ({ request, params, status, body }) => {
      const actorSession = identity.actorSession ?? options.plugins?.actorSession;
      const login = actorSession ? await actorSession(request.headers) : null;
      const actor = actorSession ? login?.actor : await identity.actor(request.headers);
      const cookie = request.headers.get("cookie");
      if (!actor || !cookie) return status(401, { error: "Sign in required" });
      let target;
      try { target = await workspaces.ownedTarget(actor, params.organizationId, params.id); }
      catch (error) {
        if (!((error instanceof IdentityError || error instanceof WorkspaceError) && [401, 403, 404].includes(error.status)))
          return status(503, { error: "Workspace lookup is temporarily unavailable" });
      }
      if (!target) return status(404, { error: "Workspace is not available" });
      try {
        if (!(await sendRelay(target, "/__mothership/ready", "GET", 4000)).ok)
          return status(425, { error: "DSH is starting" });
      } catch { return status(425, { error: "DSH is not ready" }); }
      const handoff = sessions.issue({ workspaceId: params.id, organizationId: params.organizationId,
        userId: actor.userId, identityCookie: cookie, login: login?.anchor });
      if (!handoff) return status(503, { error: "Too many pending connections" });
      const url = external(params.id);
      url.pathname = "/_handoff";
      url.hash = handoff;
      if (body?.returnTo) url.searchParams.set("returnTo", workbenchReturnPath(body.returnTo));
      return { url: url.href };
    }, { params, body: t.Optional(t.Object({ returnTo: t.Optional(t.String({ maxLength: 4096 })) })) },
  );

  const clusterHeaders = (target: Target) => new Headers({ Authorization: `Bearer ${cluster.key}`,
    "X-Mothership-Relay-Key": relayKey(options.relaySecret, target.instanceId),
  });
  const upstreamUrl = (target: Target, path: string) => new URL(
    `/api/v1/sandboxes/${target.instanceId}/proxy/v1/sandboxes/${encodeURIComponent(target.providerId)}/proxy/3080${path}`, cluster.url,
  );
  const dshCookie = async (ticket: string, target: Target) => {
    const cached = dshCookies.get(ticket);
    if (cached?.instance === target.instanceId && cached.expires > Date.now()) return cached.cookie;
    const response = await fetch(upstreamUrl(target, "/__mothership/session"), {
      headers: clusterHeaders(target), method: "POST", redirect: "error", signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return null;
    const result: unknown = await response.json();
    if (!result || typeof result !== "object" || !("cookie" in result) || typeof result.cookie !== "string" ||
      !/^dsh-auth-[\w-]+=[\w.\-=]+$/.test(result.cookie)) return null;
    for (const [key, value] of dshCookies) if (value.expires <= Date.now()) dshCookies.delete(key);
    dshCookies.set(ticket, { instance: target.instanceId, cookie: result.cookie, expires: target.expiresAt.getTime() });
    return result.cookie;
  };

  /** In a plugin transaction the original signed-in session and live member workspace stay locked until commit. */
  async function verifyBinding(
    binding: PluginWorkspaceIdentity,
    read: () => ReturnType<typeof sessions.read>,
    connection?: PostgresJsDatabase,
  ): Promise<boolean> {
    const session = read();
    if (!session || session.organizationId !== binding.organizationId || session.workspaceId !== binding.workspaceId)
      return false;
    try {
      if (connection) {
        const lockMemberSession = identity.lockWorkbenchMemberSession ?? options.plugins?.lockMemberSession;
        const lockTarget = workspaces.lockWorkbenchTarget ?? options.plugins?.lockTarget;
        if (!session.login || !lockMemberSession || !lockTarget) return false;
        const loginExpiry = await lockMemberSession(connection, session.login, binding);
        if (!loginExpiry) return false;
        const target = await lockTarget(connection, binding);
        const now = new Date();
        return (
          !!target &&
          target.instanceId === binding.instanceId &&
          target.memberId === binding.memberId &&
          target.expiresAt > now &&
          loginExpiry > now &&
          !!read()
        );
      }
      const actor = await identity.actor(new Headers({ cookie: session.identityCookie }));
      if (!actor || actor.userId !== binding.userId) return false;
      const target = await workspaces.ownedTarget(actor, session.organizationId, session.workspaceId);
      return !!target && target.instanceId === binding.instanceId && target.memberId === binding.memberId && !!read();
    } catch (error) {
      if ((error instanceof IdentityError || error instanceof WorkspaceError) && [401, 403, 404].includes(error.status))
        return false;
      throw error;
    }
  }

  function verifyPluginProof(binding: PluginUploadProof, connection?: PostgresJsDatabase) {
    return verifyBinding(
      binding,
      () => sessions.proofSession(binding.proofId, binding.workspaceId, binding.uploadId),
      connection,
    );
  }

  function start(address: { hostname: string; port: number }) {
    const host = Bun.serve<Socket>({
      ...address, reusePort: false,
      async fetch(request, server) {
        const authority = request.headers.get("host") ?? "";
        const workspaceId = authority.split(".")[0] ?? "";
        if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(workspaceId) || authority !== external(workspaceId).host)
          return new Response("Unknown workspace host", { status: 404 });
        const url = new URL(request.url);
        const origin = request.headers.get("origin");
        if ((origin && origin !== external(workspaceId).origin) || request.headers.get("sec-fetch-site") === "cross-site" && url.pathname !== "/_handoff")
          return new Response("Invalid origin", { status: 403 });
        if (url.pathname === "/_handoff") {
          if (request.method === "GET") return handoffPage(url.searchParams.get("returnTo"));
          if (request.method !== "POST" || origin !== external(workspaceId).origin)
            return new Response("Invalid request", { status: 403 });
          const contentLength = Number(request.headers.get("content-length"));
          if (contentLength !== 32) return new Response("Invalid ticket", { status: 400 });
          const session = sessions.redeem(await request.text(), workspaceId);
          if (!session) return new Response("Handoff expired", { status: 401 });
          const entry = sessions.read(session, workspaceId)!;
          return new Response(null, { status: 204, headers: {
            "Set-Cookie": `${sessionCookie}=${session}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200${secure ? "; Secure" : ""}`,
            "Cache-Control": "no-store",
            "X-Mothership-Workbench-Context": JSON.stringify({ workspaceId, organizationId: entry.organizationId, userId: entry.userId }),
          } });
        }
        if (url.pathname.startsWith("/__mothership/"))
          return new Response("Not found", { status: 404 });
        const key = request.headers.get("cookie")?.match(/(?:^|;\s*)mothership-workbench=([\w-]+)/)?.[1];
        const lookupContext = async (tolerateTargetErrors = false) => {
          const session = key ? sessions.read(key, workspaceId) : null;
          if (!session) return null;
          const actor = await identity.actor(new Headers({ cookie: session.identityCookie }));
          if (!actor || actor.userId !== session.userId) return null;
          const lookupTarget = workspaces.ownedTarget(actor, session.organizationId, workspaceId);
          const target = await (tolerateTargetErrors ? lookupTarget.catch(() => null) : lookupTarget);
          return target ? { actor, target, scope: { organizationId: session.organizationId, memberId: target.memberId }, workspaceId } : null;
        };
        if (url.pathname === dshWorkbenchConnectionPath) {
          if (request.method !== "GET") return viewerError(405, "连接检查方法无效。");
          try {
            const session = key ? sessions.read(key, workspaceId) : null;
            const actor = session ? await identity.actor(new Headers({ cookie: session.identityCookie })) : null;
            if (!session || !actor) return viewerError(401, "工作台访问已失效。");
            const access = workspaces.ownedConnection ? await workspaces.ownedConnection(actor, session.organizationId, workspaceId)
              : await workspaces.ownedTarget(actor, session.organizationId, workspaceId).then(target => target ? { target } : null);
            if (!access) return viewerError(401, "工作台访问已失效。");
            if (!access.target) return viewerError(503, "工作台正在准备连接。");
            return viewerResponse(Response.json({ userId: actor.userId, organizationId: session.organizationId, workspaceId }));
          } catch (error) {
            if ((error instanceof IdentityError || error instanceof WorkspaceError) && [401, 403, 404].includes(error.status))
              return viewerError(401, "工作台访问已失效。");
            return viewerError(503, "连接检查暂时不可用。");
          }
        }
        // This reserved namespace terminates at the browser gateway, before any DSH login or relay.
        if (url.pathname.startsWith("/_mothership/")) {
          const isPlugin = url.pathname.startsWith(pluginBrowserPath + "/") && !!options.plugins;
          const isViewer = url.pathname.startsWith(dshResourceViewerPath + "/") && !!options.viewer;
          const isRestart = url.pathname === dshWorkbenchRestartPath;
          if (!isPlugin && !isViewer && !isRestart) return viewerError(404, "找不到工作台接口。");
          if (isRestart && request.method !== "POST") return viewerError(405, "重启 DSH 需要 POST 请求。");
          if (isViewer && request.method !== "GET" && !(request.method === "PATCH" &&
              /^\/_mothership\/resources\/items\/[\da-f-]+\/preference$/i.test(url.pathname)))
            return viewerError(405, "资源请求方法无效。");
          if (request.method !== "GET" && origin !== external(workspaceId).origin)
            return viewerError(403, "无效的工作台来源。");
          try {
            const context = await lookupContext();
            if (!key || !context) return viewerError(401, "工作台访问已失效，请返回 Mothership 重新进入。");
            // Let the browser's usage deadline govern a slow report, with time for the final authorization check.
            if (url.pathname === dshResourceViewerPath + "/usage")
              server.timeout(request, Math.ceil(dshUsageRequestTimeoutMs / 1000) + 10);
            const binding = { userId: context.actor.userId, workspaceId, ...context.scope, instanceId: context.target.instanceId };
            // A second handoff can replace the cookie under an already open tab. Reject its old view before dispatch.
            const scopeTag = pluginBinding(binding);
            const bindingHeader = isPlugin ? pluginBrowserBindingHeader : dshResourceBindingHeader;
            const expected = request.headers.get(bindingHeader);
            if ((expected !== null || isRestart || isViewer && request.method !== "GET") && expected !== scopeTag)
              return viewerError(401, "工作台身份已变化，请重新打开页面。");
            if (isRestart) {
              server.timeout(request, 60);
              const result = await restartDsh(context.target);
              if (!await verifyBinding(binding, () => sessions.read(key, workspaceId)))
                return viewerError(401, "工作台访问已失效，请返回 Mothership 重新进入。");
              return viewerResponse(result);
            }
            const response = isPlugin ? await options.plugins!.browser(request, {
              identity: binding,
              verify: connection => verifyBinding(binding, () => sessions.read(key, workspaceId), connection),
              issueProof: uploadId => sessions.issueProof(key, workspaceId, uploadId),
              releaseProof: proofId => sessions.releaseProof(key, proofId),
            }) : await options.viewer!(request, { ...context, binding: scopeTag,
              verify: connection => verifyBinding(binding, () => sessions.read(key, workspaceId), connection) });
            const current = await lookupContext();
            if (!current || current.actor.userId !== context.actor.userId || current.scope.memberId !== context.scope.memberId ||
              current.target.instanceId !== context.target.instanceId) {
              await response.body?.cancel();
              return viewerError(401, "工作台访问已失效，请返回 Mothership 重新进入。");
            }
            const reply = viewerResponse(response);
            reply.headers.set(bindingHeader, scopeTag);
            return reply;
          } catch (error) {
            if ((error instanceof IdentityError || error instanceof WorkspaceError) && [401, 403, 404].includes(error.status))
              return viewerError(401, "工作台访问已失效，请返回 Mothership 重新进入。");
            return viewerError(503, isRestart ? "暂时无法核实工作台状态，请稍后重新进入工作台。" : "资源查询暂时不可用，请稍后重试。");
          }
        }
        if (url.searchParams.has("token")) return new Response("Not found", { status: 404 });
        const lookup = async () => (await lookupContext(true))?.target ?? null;
        try {
          const context = await lookupContext(true);
          const target = context?.target;
          if (!key || !target) return new Response("Return to Mothership to open your workspace", { status: 401 });
          let pluginRpcBody: string | undefined;
          let pluginRpcBinding: PluginWorkspaceIdentity | undefined;
          const pluginRpc = url.pathname === "/api/" + dshPluginAuthorMethod || url.pathname === "/api/" + dshPluginInstallMethod;
          if (request.method === "POST" && pluginRpc) {
            if (!options.plugins || origin !== external(workspaceId).origin)
              return viewerError(403, "无效的工作台来源。");
            const envelope = await readPluginEnvelope(request);
            if (envelope instanceof Response) return envelope;
            pluginRpcBinding = { userId: context.actor.userId, workspaceId, ...context.scope, instanceId: target.instanceId };
            if (envelope.binding !== pluginBinding(pluginRpcBinding))
              return viewerError(401, "工作台身份已变化，请重新打开插件页。");
            pluginRpcBody = envelope.body;
          }
          let cookie = await dshCookie(key, target);
          if (!cookie) return new Response("DSH is starting. Return to Mothership and retry shortly.", { status: 503 });
          const headers = clusterHeaders(target);
          headers.set("X-Mothership-DSH-Cookie", cookie);
          if (request.headers.get("upgrade")?.toLowerCase() === "websocket") {
            if (url.pathname !== "/api/remote.mux" || origin !== external(workspaceId).origin || opened.size >= 512)
              return new Response("WebSocket unavailable", { status: 403 });
            const wsUrl = new URL(`/api/v1/sandboxes/${target.instanceId}/ws/3080${url.pathname}${url.search}`, cluster.url);
            wsUrl.protocol = wsUrl.protocol === "https:" ? "wss:" : "ws:";
            const protocols = request.headers.get("sec-websocket-protocol")?.split(",").map((value) => value.trim());
            const Client = WebSocket as typeof WebSocket & (new (url: URL, options: { headers: Record<string, string>; protocols?: string[] }) => WebSocket);
            const upstream = new Client(wsUrl, { headers: Object.fromEntries(headers), protocols });
            upstream.binaryType = "arraybuffer";
            const state: Socket = { upstream, verify: async () => (await lookup())?.instanceId === target.instanceId };
            upstream.addEventListener("message", ({ data }) => {
              const socket = state.socket;
              if (!socket) return;
              const sent = typeof data === "string" ? socket.sendText(data) :
                data instanceof ArrayBuffer ? socket.sendBinary(data) : 0;
              // Bun returns -1 after queuing a frame under backpressure; its configured buffer limit still applies.
              if (sent === 0) socket.close(1013);
            });
            upstream.addEventListener("close", () => state.socket?.close(1001));
            const success = await waitForOpen(upstream);
            if (!success || !await state.verify()) {
              upstream.close();
              return new Response("Upstream connection unavailable", { status: 502 });
            }
            const responseHeaders = new Headers();
            if (upstream.protocol) responseHeaders.set("Sec-WebSocket-Protocol", upstream.protocol);
            if (server.upgrade(request, { data: state, headers: responseHeaders })) return;
            upstream.close();
            return new Response("Invalid WebSocket upgrade", { status: 400 });
          }
          for (const name of ["accept", "content-type", "range", "if-none-match", "if-modified-since"]) {
            const value = request.headers.get(name);
            if (value) headers.set(name, value);
          }
          const init = { method: request.method, headers,
            body: ["GET", "HEAD"].includes(request.method) ? undefined : pluginRpcBody ?? request.body,
            duplex: "half" as const, redirect: "manual" as const, signal: request.signal };
          const upstream = upstreamUrl(target, url.pathname + url.search);
          const stillBound = () => !pluginRpcBinding || verifyBinding(pluginRpcBinding, () => sessions.read(key, workspaceId));
          if (!await stillBound()) return viewerError(401, "工作台访问已失效。");
          let response = await fetch(upstream, init);
          if (!await stillBound()) {
            await response.body?.cancel();
            return viewerError(401, "工作台访问已失效。");
          }
          if (request.method === "GET" && response.status === 401) {
            dshCookies.delete(key);
            cookie = await dshCookie(key, target);
            if (cookie) {
              await response.body?.cancel();
              headers.set("X-Mothership-DSH-Cookie", cookie);
              response = await fetch(upstream, init);
            }
          }
          const outgoing = new Headers(response.headers);
          for (const name of ["set-cookie", "server", "content-encoding", "content-length", "connection", "transfer-encoding"]) outgoing.delete(name);
          outgoing.set("Cache-Control", "no-store");
          outgoing.set("Referrer-Policy", "no-referrer");
          // Plugin events can stay quiet indefinitely; Bun's default idle timeout otherwise breaks the stream.
          if (outgoing.get("Content-Type")?.toLowerCase().startsWith("text/event-stream")) server.timeout(request, 0);
          return new Response(response.body, { status: response.status, headers: outgoing });
        } catch {
          return new Response("Workspace connection unavailable", { status: 502 });
        }
      },
      websocket: {
        maxPayloadLength: limit, backpressureLimit: limit, closeOnBackpressureLimit: true, idleTimeout: 120,
        open(socket) {
          socket.data.socket = socket;
          opened.add(socket.data);
          if (socket.data.upstream.readyState !== WebSocket.OPEN) socket.close(1011);
        },
        message(socket, value) {
          const upstream = socket.data.upstream;
          if (upstream.readyState !== WebSocket.OPEN || upstream.bufferedAmount > limit) { socket.close(1013); return; }
          upstream.send(value);
        },
        close(socket) { opened.delete(socket.data); socket.data.upstream.close(); },
      },
    });
    const timer = setInterval(() => {
      for (const item of opened) {
        if (item.busy) continue;
        item.busy = true;
        void item.verify().then((valid) => { if (!valid) item.socket?.close(1008); },
          () => item.socket?.close(1011)).finally(() => { item.busy = false; });
      }
    }, 2000);
    timer.unref();
    return { port: host.port, async stop() { clearInterval(timer); await host.stop(true); } };
  }
  return { plugin, start, verifyPluginProof };
}

function waitForOpen(socket: WebSocket) {
  return new Promise<boolean>((resolve) => {
    const finish = (value: boolean) => { clearTimeout(timer); resolve(value); };
    const timer = setTimeout(() => finish(false), 5000);
    socket.addEventListener("open", () => finish(true), { once: true });
    socket.addEventListener("error", () => finish(false), { once: true });
    socket.addEventListener("close", () => finish(false), { once: true });
  });
}

function handoffPage(returnTo: string | null) {
  const destination = JSON.stringify(workbenchReturnPath(returnTo)).replace(/</g, "\\u003c");
  return new Response(`<!doctype html><meta charset="utf-8"><title>进入工作台</title><p id="state">正在连接工作台…</p>
<script>const ticket=location.hash.slice(1);const destination=${destination}; history.replaceState(null,"",location.pathname);
(async()=>{const response=await fetch("/_handoff",{method:"POST",body:ticket});
if(response.ok){try{sessionStorage.setItem(${JSON.stringify(dshWorkbenchContextKey)},response.headers.get("X-Mothership-Workbench-Context")||"null")}catch{}location.replace(destination)} else state.textContent="登录链接已过期，请返回 Mothership 重试。"})()
.catch(()=>{state.textContent="无法连接工作台，请返回 Mothership 重试。"});</script>`, {
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
      "Content-Security-Policy": "default-src 'none'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'" },
  });
}
