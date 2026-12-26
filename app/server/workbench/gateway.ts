import { wrapApiResponse } from "@mothership/api/server";
import type { Brand } from "@mothership/ui/brand";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { PluginWorkspaceIdentity } from "@mothership/plugins/contracts";
import type { ServerWebSocket } from "bun";
import { Elysia, t } from "elysia";
import { dshAppExportMethod, dshPluginAuthorMethod, dshPluginInstallMethod, dshResourceBindingHeader, dshResourceViewerPath, dshUsageRequestTimeoutMs, dshWorkbenchConnectionPath, dshWorkbenchContextKey, dshWorkbenchRestartPath, isWorkbenchApiPath, workbenchReturnPath } from "@mothership/dsh-integration/contracts";
import type { DshViewerContext } from "@mothership/dsh-integration";
import { IdentityError, type Actor, type createIdentityModule, type WorkbenchLoginAnchor } from "@mothership/identity";
import { relayKey, WorkspaceError, type createSandboxesModule } from "@mothership/sandboxes";
import type { PluginBrowserHandler, PluginUploadProof } from "@mothership/plugins";
import { pluginBinding, readPluginEnvelope } from "./plugin-author";
import { appExportBrowserPath, pluginBrowserBindingHeader, pluginBrowserPath } from "@mothership/plugins/contracts";
import { createDirectAccess } from "./direct";
import { createWorkbenchSessions, type RelayStore } from "./sessions";
import { serveLocalRuntime } from "./local-update";
import type { LocalBinding, LocalRuntimeRelease, createWorkbenchesModule } from "@mothership/workbenches";
import { createLocalTransport, RelayError, sameLocalBinding, type DeviceSocketState, type LocalDeviceTransportOptions } from "./local-transport";
import { dshWorkbenchAppearancePath, dshWorkbenchUpdatePath, type DshReleaseDescriptor } from "@mothership/dsh-integration/contracts";
import { serveWorkbenchAppearance, type WorkbenchAppearanceReader } from "./appearance";
import { dshUpdateError, readDshUpdateRequest, restartUnknown, serveDshUpdate } from "./cloud-update";

type Identity = Pick<ReturnType<typeof createIdentityModule>, "actor"> & Partial<Pick<ReturnType<typeof createIdentityModule>, "actorSession" | "lockWorkbenchMemberSession">>;
type Workspaces = Pick<ReturnType<typeof createSandboxesModule>["service"], "ownedTarget" | "adminTarget"> &
  Partial<Pick<ReturnType<typeof createSandboxesModule>["service"], "lockWorkbenchTarget" | "ownedConnection">>;
type Target = NonNullable<Awaited<ReturnType<Workspaces["ownedTarget"]>>>;
// Old workspace adapters cannot distinguish unavailable targets from expired ownership.
function ownedConnection(workspaces: Workspaces, actor: Actor, organizationId: string, workspaceId: string) {
  return workspaces.ownedConnection ? workspaces.ownedConnection(actor, organizationId, workspaceId)
    : workspaces.ownedTarget(actor, organizationId, workspaceId).then(target => target ? { target } : null);
}

type DshSessionCookie = { instance: string; cookie?: string; expires: number; completion?: string };
type LocalTarget = { instanceId: string; memberId: string; localBinding: LocalBinding };
type BrowserSocket = {
  kind: "browser";
  upstream: { readyState: number; bufferedAmount: number; send(value: string | Buffer<ArrayBuffer>): void; close(code?: number, reason?: string): void };
  attach?: (receive: (frame: string | Uint8Array) => void, close: (code: number, reason: string) => void) => void;
  verify(): Promise<boolean>;
  socket?: ServerWebSocket<Socket>;
  busy?: boolean;
};
type Socket = BrowserSocket | DeviceSocketState;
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

const viewerCodes = {
  401: "ACCESS_REVOKED", 403: "INVALID_ORIGIN", 404: "WORKBENCH_MISSING", 405: "METHOD_NOT_ALLOWED",
  409: "BUSY", 504: "GATEWAY_TIMEOUT",
};
function viewerError(...[status, error, reason]: [keyof typeof viewerCodes, string] |
  [503, string, "WORKBENCH_RESTART_REJECTED" | "NOT_READY" | "WORKBENCH_LOOKUP_FAILED"]) {
  const code = status === 503 ? reason : viewerCodes[status];
  return viewerResponse(Response.json({ error, code }, { status }));
}

/** Creates the authenticated browser handoff and a separately hosted DSH gateway. */
export function createWorkbench(options: {
  identity: Identity; workspaces?: Workspaces; cluster?: { url: URL; key: string };
  local?: Omit<LocalDeviceTransportOptions, "verifyControl"> & { runtimeRelease?: LocalRuntimeRelease;
    catalog: Pick<ReturnType<typeof createWorkbenchesModule>["catalog"], "bindingCurrent" | "lockLocalTarget" | "authorizeRuntime"> };
  platformOrigin: URL;
  domain: string; port: number; secure: boolean; relaySecret: string; relayStore?: RelayStore;
  cloudRelease?: { descriptor: DshReleaseDescriptor; consoleOrigin: string };
  viewer?: WorkbenchResourceViewer;
  appearance?: () => Brand | null | Promise<Brand | null>;
  workbenchAppearance?: WorkbenchAppearanceReader;
  plugins?: {
    browser: PluginBrowserHandler;
    exports?: PluginBrowserHandler;
    canSubmit?(identity: PluginWorkspaceIdentity): Promise<boolean>;
    canExport?(identity: PluginWorkspaceIdentity): Promise<boolean>;
    actorSession: ReturnType<typeof createIdentityModule>["actorSession"];
    lockMemberSession: ReturnType<typeof createIdentityModule>["lockWorkbenchMemberSession"];
    lockTarget: ReturnType<typeof createSandboxesModule>["service"]["lockWorkbenchTarget"];
  };
}) {
  const { identity, workspaces, cluster, domain, port, secure, local, platformOrigin } = options;
  if (!!workspaces !== !!cluster) throw new Error("Cloud workbench transport requires both workspaces and cluster");
  const sessions = createWorkbenchSessions(Date.now, undefined, options.relayStore);
  const opened = new Set<BrowserSocket>();
  const restarting = new Set<string>();
  const dshCookies = new Map<string, DshSessionCookie>();
  const external = (workspaceId: string) => new URL(`${secure ? "https" : "http"}://${workspaceId}.${domain}${port ? ":" + port : ""}`);
  const activeDevice = (binding: LocalBinding) => {
    const current = local?.connections.current(binding.workspaceId);
    return current && sameLocalBinding(current, binding) && !current.signal.aborted ? current : null;
  };
  const direct = local ? createDirectAccess(sessions, {
    current: activeDevice, authorize: local.catalog.authorizeRuntime,
    origin: host => external(host).origin,
  }) : undefined;
  const transport = local ? createLocalTransport({
    ...local, direct: direct?.request, verifyControl: binding => local.catalog.bindingCurrent(binding),
  }, platformOrigin) : undefined;

  function localHandoff(binding: LocalBinding, login: WorkbenchLoginAnchor, id: string, cancel: boolean) {
    const status = direct?.operation(binding, login, id, cancel);
    const headers = { "Cache-Control": "no-store" };
    return status ? Response.json({ status }, { headers })
      : Response.json({ code: "WORKBENCH_HANDOFF_EXPIRED", error: "本机打开请求已失效" }, { status: 404, headers });
  }

  const getLogin = (request: Request) => (identity.actorSession ?? options.plugins?.actorSession)?.(request.headers);

  /** Starts a one-time handoff to the exact origin of a still-active local binding. */
  async function connectLocal(request: Request, binding: LocalBinding, returnTo?: string, mode?: "local" | "relay") {
    const fail = (status: number, code: string, error: string) => Response.json({ error, code }, {
      status, headers: { "Cache-Control": "no-store" },
    });
    try {
      const login = await getLogin(request);
      const cookie = request.headers.get("cookie");
      if (!login || !cookie || login.actor.userId !== binding.userId) return fail(401, "SIGN_IN_REQUIRED", "Sign in required");
      if (!local || !await local.catalog.bindingCurrent(binding)) return fail(409, "GENERATION_CHANGED", "Workbench binding changed");
      const device = activeDevice(binding);
      if (!device) return fail(503, "DEVICE_OFFLINE", "Local device is offline");
      if (device.dshState === "failed") return fail(503, "DSH_FAILED", "DSH could not start");
      if (device.dshState !== "ready") return fail(425, "DSH_STARTING", "DSH is starting");
      if (mode === "local") {
        if (!direct || !device.direct?.port)
          return fail(409, "LOCAL_OPEN_UNAVAILABLE", "本机入口暂不可用，请使用普通「打开」");
        const issued = direct.issue(binding, login.anchor, cookie, device);
        if (!issued) return fail(503, "WORKBENCH_PENDING_LIMIT", "打开请求过多，请稍后重试");
        const url = new URL(`http://l-${binding.originId}.${issued.loginRef}.localhost:${device.direct.port}/_handoff`);
        if (returnTo) url.searchParams.set("returnTo", workbenchReturnPath(returnTo));
        return Response.json({ url: url.href, ticket: issued.ticket, operationId: issued.operationId }, { headers: { "Cache-Control": "no-store" } });
      }
      const handoff = sessions.issue({ workspaceId: binding.workspaceId, organizationId: binding.organizationId,
        userId: login.actor.userId, identityCookie: cookie, login: login.anchor, localBinding: binding });
      if (!handoff) return fail(503, "WORKBENCH_PENDING_LIMIT", "Too many pending connections");
      const url = external("l-" + binding.originId);
      url.pathname = "/_handoff";
      if (returnTo) url.searchParams.set("returnTo", workbenchReturnPath(returnTo));
      return Response.json({ url: url.href, ticket: handoff }, { headers: { "Cache-Control": "no-store" } });
    } catch { return fail(503, "WORKBENCH_LOOKUP_FAILED", "Workbench lookup is temporarily unavailable"); }
  }

  function updateLocal(request: Request, binding: LocalBinding, anchor: WorkbenchLoginAnchor, restart = false, live = () => true) {
    if (!local || !transport) return Promise.resolve(dshUpdateError(404, "WORKSPACE_UNAVAILABLE"));
    const device = activeDevice(binding);
    return serveLocalRuntime({
      request, binding, anchor, device, restart, live, release: local.runtimeRelease, authorize: local.catalog.authorizeRuntime,
      runtime: transport.runtime, current: () => !request.signal.aborted && activeDevice(binding) === device,
    });
  }

  const workspacePath = "/api/organizations/:organizationId/sandboxes/:id";
  const params = t.Object({ organizationId: id, id });
  const requireActor = async (request: Request) => {
    const actor = await identity.actor(request.headers);
    if (!actor) throw new WorkspaceError(401, "Sign in required", "SIGN_IN_REQUIRED");
    return actor;
  };
  const sendRelay = (target: Target, path: string, method: string, timeout: number, body?: unknown) => {
    const headers = clusterHeaders(target);
    if (body !== undefined) headers.set("Content-Type", "application/json");
    return fetch(upstreamUrl(target, path), { headers, method, body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "error", signal: AbortSignal.timeout(timeout) });
  };
  const clearDshCookies = (instanceId: string, completion?: string) => {
    // Preparation can still issue old cookies. Invalidate each ticket once more when the operation settles.
    for (const [ticket, entry] of dshCookies) {
      if (entry.instance !== instanceId || (completion && completion === entry.completion)) continue;
      dshCookies.set(ticket, { instance: instanceId, expires: entry.expires, completion });
    }
  };
  async function updateDsh(request: Request, workspaceId: string, target: Target, verify: () => Promise<boolean>) {
    if (!options.cloudRelease) return dshUpdateError(404, "WORKSPACE_UNAVAILABLE");
    const confirm = request.method === "POST" ? await readDshUpdateRequest(request) : undefined;
    if (confirm instanceof Response) return confirm;
    return serveDshUpdate({ workspaceId, instanceId: target.instanceId, release: options.cloudRelease.descriptor, confirm,
      relay: (path, method, timeout, body) => sendRelay(target, path, method, timeout, body),
      verify, invalidateSessions: completion => clearDshCookies(target.instanceId, completion) });
  }
  async function consoleUpdate(request: Request, organizationId: string, workspaceId: string) {
    if (!options.cloudRelease || !workspaces) return dshUpdateError(404, "WORKSPACE_UNAVAILABLE");
    if (request.method === "POST" && request.headers.get("origin") !== options.cloudRelease.consoleOrigin)
      return viewerError(403, "无效的控制台来源。");
    const actor = await requireActor(request);
    const owned = (current: Actor) => ownedConnection(workspaces, current, organizationId, workspaceId);
    const access = await owned(actor);
    if (!access) return dshUpdateError(404, "WORKSPACE_UNAVAILABLE");
    const { target } = access;
    if (!target) return dshUpdateError(409, "WORKSPACE_UNAVAILABLE");
    return updateDsh(request, workspaceId, target, async () => {
      try {
        const current = await identity.actor(request.headers);
        if (current?.userId !== actor.userId) return false;
        const latest = (await owned(current))?.target;
        return latest?.instanceId === target.instanceId && latest.memberId === target.memberId;
      } catch (error) {
        if ((error instanceof IdentityError || error instanceof WorkspaceError) && [401, 403, 404].includes(error.status)) return false;
        throw error;
      }
    });
  }
  /** Serialize member requests through native readiness so another tab cannot interrupt the new Host during startup. */
  async function restartDsh(target: Target) {
    const busy = () => viewerError(409, "DSH 正在重启，请稍候。");
    if (restarting.has(target.instanceId)) return busy();
    restarting.add(target.instanceId);
    // Include the stop grace period and 45-second startup budget within the browser's 60-second timeout.
    const deadline = Date.now() + 55_000;
    try {
      const response = await sendRelay(target, "/__mothership/restart", "POST", 15_000);
      if (response.status === 409) return busy();
      if (response.status >= 500 || response.status === 408 || response.status === 499) {
        clearDshCookies(target.instanceId);
        return restartUnknown();
      }
      if (response.status !== 202) return viewerError(503, "DSH restart rejected. Check the workspace connection.", "WORKBENCH_RESTART_REJECTED");
      // The sandbox id survives a process restart, but the old native Web login may no longer work.
      clearDshCookies(target.instanceId);
      do {
        const ready = await sendRelay(target, "/__mothership/ready", "GET", 3000).catch(() => null);
        if (ready?.status === 204) return new Response(null, { status: 204 });
        await Bun.sleep(500);
      } while (Date.now() < deadline);
      return viewerError(504, "已发起重启，DSH 尚未就绪。请稍后重新连接工作台。");
    } catch {
      clearDshCookies(target.instanceId);
      return restartUnknown();
    } finally {
      restarting.delete(target.instanceId);
    }
  }
  const plugin = workspaces ? new Elysia({ name: "mothership.workbench" })
    .onError(({ error, status }) => {
      if (error instanceof WorkspaceError || error instanceof IdentityError)
        return status(error.status, { error: error.message, code: error.code, params: error.params });
    })
    .get(workspacePath + "/dsh-update", ({ request, params }) => consoleUpdate(request, params.organizationId, params.id),
      { params, detail: { summary: "Read this member's cloud DSH update status" } })
    .post(workspacePath + "/dsh-update", ({ request, params }) => consoleUpdate(request, params.organizationId, params.id),
      { params, parse: "none", detail: { summary: "Apply the confirmed cloud DSH release in the current instance" } })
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
    async ({ request, params, status, body, set }) => {
      set.headers["Cache-Control"] = "no-store";
      const actorSession = identity.actorSession ?? options.plugins?.actorSession;
      const login = actorSession ? await actorSession(request.headers) : null;
      const actor = actorSession ? login?.actor : await identity.actor(request.headers);
      const cookie = request.headers.get("cookie");
      if (!actor || !cookie) return status(401, { code: "SIGN_IN_REQUIRED", error: "Sign in required" });
      let target;
      try { target = await workspaces.ownedTarget(actor, params.organizationId, params.id); }
      catch (error) {
        if (!((error instanceof IdentityError || error instanceof WorkspaceError) && [401, 403, 404].includes(error.status)))
          return status(503, { code: "WORKBENCH_LOOKUP_FAILED", error: "Workspace lookup is temporarily unavailable" });
      }
      if (!target) return status(404, { code: "WORKBENCH_MISSING", error: "Workspace is not available" });
      try {
        const ready = await sendRelay(target, "/__mothership/ready", "GET", 4000);
        void ready.body?.cancel().catch(() => {});
        // The relay uses 503 while starting. Cluster also uses 503 for unreachable nodes.
        // Only a readiness signal may trigger the console's 425 polling loop.
        if (ready.status === 401 || ready.status === 403)
          return status(502, { code: "WORKBENCH_UPSTREAM_AUTH_FAILED", error: "Workspace service authentication failed" });
        if (!ready.ok) {
          if (ready.headers.get("X-Cluster-Error") !== "true" && [425, 503].includes(ready.status))
            return status(425, { code: "DSH_STARTING", error: "DSH is starting" });
          return status(503, { code: "RELAY_UNREACHABLE", error: "Workspace connection unavailable" });
        }
      } catch { return status(503, { code: "RELAY_UNREACHABLE", error: "Workspace connection unavailable" }); }
      const handoff = sessions.issue({ workspaceId: params.id, organizationId: params.organizationId,
        userId: actor.userId, identityCookie: cookie, login: login?.anchor });
      if (!handoff) return status(503, { code: "WORKBENCH_PENDING_LIMIT", error: "Too many pending connections" });
      const url = external(params.id);
      url.pathname = "/_handoff";
      if (body?.returnTo) url.searchParams.set("returnTo", workbenchReturnPath(body.returnTo));
      return { url: url.href, ticket: handoff };
    }, { params, body: t.Optional(t.Object({ returnTo: t.Optional(t.String({ maxLength: 4096 })) })) },
  ) : new Elysia({ name: "mothership.workbench" });

  const clusterHeaders = (target: Target) => new Headers({ Authorization: `Bearer ${cluster!.key}`,
    "X-Mothership-Relay-Key": relayKey(options.relaySecret, target.instanceId),
  });
  const upstreamUrl = (target: Target, path: string) => new URL(
    `/api/v1/sandboxes/${target.instanceId}/proxy/v1/sandboxes/${encodeURIComponent(target.providerId)}/proxy/3080${path}`, cluster!.url,
  );
  const dshCookie = async (ticket: string, target: Target) => {
    const cached = dshCookies.get(ticket);
    if (cached?.instance === target.instanceId && cached.cookie && cached.expires > Date.now()) return cached.cookie;
    for (const [key, value] of dshCookies) if (value.expires <= Date.now()) dshCookies.delete(key);
    // Replace the entry before awaiting so a late response cannot repopulate an invalidated ticket.
    const entry: DshSessionCookie = { instance: target.instanceId, expires: target.expiresAt.getTime(),
      completion: cached?.instance === target.instanceId ? cached.completion : undefined };
    dshCookies.set(ticket, entry);
    const response = await fetch(upstreamUrl(target, "/__mothership/session"), {
      headers: clusterHeaders(target), method: "POST", redirect: "error", signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return null;
    const result: unknown = await response.json();
    if (!result || typeof result !== "object" || !("cookie" in result) || typeof result.cookie !== "string" ||
      !/^dsh-auth-[\w-]+=[\w.\-=]+$/.test(result.cookie)) return null;
    entry.cookie = result.cookie;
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
        if (!session.login || !lockMemberSession) return false;
        const loginExpiry = await lockMemberSession(connection, session.login, binding, session.localBinding ? "workbench.manage" : "workspace.open");
        if (!loginExpiry) return false;
        if (session.localBinding) {
          const active = session.localBinding;
          return binding.userId === session.userId && binding.instanceId === active.originId && binding.memberId === active.memberId &&
            !!local && await local.catalog.lockLocalTarget(connection, active) && loginExpiry > new Date() && !!read();
        }
        const lockTarget = workspaces?.lockWorkbenchTarget ?? options.plugins?.lockTarget;
        const target = await lockTarget?.(connection, binding);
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
      if (session.localBinding) {
        return session.localBinding.originId === binding.instanceId && session.localBinding.memberId === binding.memberId &&
          !!local && await local.catalog.bindingCurrent(session.localBinding) && !!read();
      }
      const target = await workspaces?.ownedTarget(actor, session.organizationId, session.workspaceId);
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
      () => sessions.proofSession(binding.proofId, binding.workspaceId, binding.uploadId, binding.instanceId) ??
        sessions.proofSession(binding.proofId, binding.workspaceId, binding.uploadId),
      connection,
    );
  }

  function start(address: { hostname: string; port: number }) {
    const host = Bun.serve<Socket>({
      ...address, reusePort: false,
      async fetch(request, server) {
        const url = new URL(request.url);
        if (transport?.matches(url.pathname)) return transport.upgrade(request, server);
        const browserApi = isWorkbenchApiPath(url.pathname);
        const started = performance.now();
        const exportDownload = url.pathname.startsWith(appExportBrowserPath + "/") && url.pathname.endsWith("/download");
        const reply = (response: Response) => wrapApiResponse(request, response,
          exportDownload ? appExportBrowserPath + "/:id/download" : "/api/v1/workbench/*", started);
        const reject = (status: 401 | 403 | 404, message: string) => {
          if (browserApi) return reply(viewerError(status, message));
          if (url.pathname === "/_handoff") return handoffError(status, viewerCodes[status], message);
          return new Response(message, { status });
        };
        const authority = request.headers.get("host") ?? "";
        const hostLabel = authority.split(".")[0] ?? "";
        const isLocal = hostLabel.startsWith("l-");
        const originId = isLocal ? hostLabel.slice(2) : undefined;
        if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(originId ?? hostLabel) || authority !== external(hostLabel).host ||
            (isLocal ? !local : !workspaces))
          return reject(404, "Unknown workspace host");
        const origin = request.headers.get("origin");
        const isHandoff = url.pathname === "/_handoff";
        const form = isHandoff && request.method === "POST" && origin === platformOrigin.origin;
        if (!form && ((origin && origin !== external(hostLabel).origin) || request.headers.get("sec-fetch-site") === "cross-site" && !isHandoff))
          return reject(403, "Invalid origin");
        if (isHandoff) {
          const returnTo = url.searchParams.get("returnTo");
          if (request.method === "GET") return handoffPage(returnTo, "WORKBENCH_HANDOFF_REQUIRED", secure);
          const length = Number(request.headers.get("content-length"));
          if (form) {
            if (length !== "ticket=".length + 32 || request.headers.get("content-type")?.split(";")[0] !== "application/x-www-form-urlencoded")
              return handoffError(400, "INVALID_REQUEST", "Invalid form");
            const token = /^ticket=([A-Za-z0-9_-]{32})$/.exec(await request.text())?.[1];
            const binding = token ? sessions.bind(token, hostLabel) : null;
            return handoffPage(returnTo, binding ?? "WORKBENCH_HANDOFF_EXPIRED", secure);
          }
          if (request.method !== "POST" || origin !== external(hostLabel).origin)
            return handoffError(403, request.method === "POST" ? "INVALID_ORIGIN" : "METHOD_NOT_ALLOWED", "Invalid request");
          if (length !== 32) return handoffError(400, "INVALID_REQUEST", "Invalid ticket");
          const selector = await request.text();
          if (!/^[A-Za-z0-9_-]{32}$/.test(selector)) return handoffError(400, "INVALID_REQUEST", "Invalid ticket");
          const name = handoffCookie(selector);
          const cookies = request.headers.get("cookie")?.split(/;\s*/).filter(pair => pair.startsWith(name + "="));
          const proof = cookies?.length === 1 ? cookies[0]!.slice(name.length + 1) : "";
          const pending = sessions.pending(selector, hostLabel, proof);
          if (!pending) return handoffError(401, "WORKBENCH_HANDOFF_EXPIRED", "Handoff expired");
          try {
            const actor = await identity.actor(new Headers({ cookie: pending.identityCookie }));
            if (!actor || actor.userId !== pending.userId)
              return handoffError(401, "WORKBENCH_HANDOFF_EXPIRED", "Handoff expired");
            if (isLocal) {
              if (!pending.localBinding || !await local!.catalog.bindingCurrent(pending.localBinding))
                return handoffError(401, "WORKBENCH_HANDOFF_EXPIRED", "Handoff expired");
              if (activeDevice(pending.localBinding)?.dshState !== "ready")
                return handoffError(503, "NOT_READY", "Local device is not ready");
            } else if (!await workspaces!.ownedTarget(actor, pending.organizationId, pending.workspaceId)) {
              return handoffError(401, "WORKBENCH_HANDOFF_EXPIRED", "Handoff expired");
            }
          } catch (error) {
            if ((error instanceof IdentityError || error instanceof WorkspaceError) && [401, 403, 404].includes(error.status))
              return handoffError(401, "WORKBENCH_HANDOFF_EXPIRED", "Handoff expired");
            return handoffError(503, "WORKBENCH_LOOKUP_FAILED", "Workbench lookup is temporarily unavailable");
          }
          let session;
          try { session = await sessions.redeem(selector, hostLabel, proof); }
          catch { return handoffError(503, "WORKBENCH_LOOKUP_FAILED", "Workbench lookup is temporarily unavailable"); }
          if (!session) return sessions.pending(selector, hostLabel, proof)
            ? handoffError(503, "WORKBENCH_PENDING_LIMIT", "Workbench session capacity reached")
            : handoffError(401, "WORKBENCH_HANDOFF_EXPIRED", "Handoff expired");
          const entry = sessions.read(session, hostLabel)!;
          const headers = new Headers({
            "Set-Cookie": `${sessionCookie}=${session}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200${secure ? "; Secure" : ""}`,
            "Cache-Control": "no-store",
            "X-Mothership-Workbench-Context": JSON.stringify({ workspaceId: entry.workspaceId, organizationId: entry.organizationId, userId: entry.userId, ...(originId ? { originId } : {}) }),
          });
          headers.append("Set-Cookie", handoffCookieHeader(selector, "", secure));
          return new Response(null, { status: 204, headers });
        }
        if (url.pathname.startsWith("/__mothership/"))
          return new Response("Not found", { status: 404 });
        const exportRpc = url.pathname === "/api/" + dshAppExportMethod;
        const pluginRpc = exportRpc || url.pathname === "/api/" + dshPluginAuthorMethod || url.pathname === "/api/" + dshPluginInstallMethod;
        const authorization = request.headers.get("authorization") ?? "";
        const viaDirect = authorization.startsWith("Bearer direct.");
        const key = viaDirect ? direct?.consume(authorization.slice("Bearer direct.".length), hostLabel)
          : request.headers.get("cookie")?.match(/(?:^|;\s*)mothership-workbench=([\w-]+)/)?.[1];
        if (viaDirect && (!isLocal || !key || request.headers.has("upgrade") || !browserApi && !(pluginRpc && request.method === "POST")))
          return reject(401, "本机工作台访问已失效。");
        if (key && !viaDirect) {
          try { await sessions.restore(key, hostLabel); }
          catch {
            return browserApi ? reply(viewerError(503, "Workbench lookup is temporarily unavailable", "WORKBENCH_LOOKUP_FAILED"))
              : new Response(null, { status: 503, headers: { "Cache-Control": "no-store" } });
          }
        }
        const pool = viaDirect ? sessions.direct : sessions;
        const lookupContext = async (tolerateTargetErrors = false) => {
          const session = key ? pool.read(key, hostLabel) : null;
          if (!session) return null;
          const actor = await identity.actor(new Headers({ cookie: session.identityCookie }));
          if (!actor || actor.userId !== session.userId) return null;
          const { workspaceId, localBinding } = session;
          let target: LocalTarget | Target | null;
          if (!localBinding && request.method === "GET" &&
              (url.pathname === dshWorkbenchAppearancePath || url.pathname === dshResourceViewerPath + "/account")) {
            // These reads clear the presentation on denial. Preserve ownership across a cloud restart.
            const access = await ownedConnection(workspaces!, actor, session.organizationId, workspaceId);
            if (!access) return null;
            if (!access.target) return { target: null } as const;
            target = access.target;
          } else {
            const lookupTarget = localBinding ? local!.catalog.bindingCurrent(localBinding).then(allowed => allowed ? {
              localBinding, instanceId: localBinding.originId, memberId: localBinding.memberId,
            } satisfies LocalTarget : null) : workspaces!.ownedTarget(actor, session.organizationId, workspaceId);
            target = await (tolerateTargetErrors ? lookupTarget.catch(() => null) : lookupTarget);
          }
          return target ? { actor, target, scope: { organizationId: session.organizationId, memberId: target.memberId }, workspaceId } : null;
        };
        // Retired and unknown paths terminate here before any native DSH login or relay.
        if (browserApi) return reply(await serveBrowserApi());
        async function serveBrowserApi(): Promise<Response> {
          if (url.pathname === dshWorkbenchConnectionPath) {
            if (request.method !== "GET") return viewerError(405, "连接检查方法无效。");
            try {
              const session = key ? pool.read(key, hostLabel) : null;
              const actor = session ? await identity.actor(new Headers({ cookie: session.identityCookie })) : null;
              if (!session || !actor || actor.userId !== session.userId) return viewerError(401, "工作台访问已失效。");
              const { workspaceId, localBinding } = session;
              if (localBinding) {
                if (!await local!.catalog.bindingCurrent(localBinding)) return viewerError(401, "工作台访问已失效。");
                if (activeDevice(localBinding)?.dshState !== "ready") return viewerError(503, "工作台正在准备连接。", "NOT_READY");
                return viewerResponse(Response.json({ userId: actor.userId, organizationId: session.organizationId, workspaceId, originId, ...(viaDirect ? { mode: "local" } : {}) }));
              }
              const access = await ownedConnection(workspaces!, actor, session.organizationId, workspaceId);
              if (!access) return viewerError(401, "工作台访问已失效。");
              if (!access.target) return viewerError(503, "工作台正在准备连接。", "NOT_READY");
              return viewerResponse(Response.json({ userId: actor.userId, organizationId: session.organizationId, workspaceId }));
            } catch (error) {
              if ((error instanceof IdentityError || error instanceof WorkspaceError) && [401, 403, 404].includes(error.status))
                return viewerError(401, "工作台访问已失效。");
              return viewerError(503, "连接检查暂时不可用。", "WORKBENCH_LOOKUP_FAILED");
            }
          }
          const isExport = url.pathname === appExportBrowserPath || url.pathname.startsWith(appExportBrowserPath + "/");
          const pluginHandler = isExport ? options.plugins?.exports :
            url.pathname.startsWith(pluginBrowserPath + "/") ? options.plugins?.browser : undefined;
          const isViewer = url.pathname.startsWith(dshResourceViewerPath + "/") && !!options.viewer;
          const isRestart = url.pathname === dshWorkbenchRestartPath;
          const isUpdate = url.pathname === dshWorkbenchUpdatePath;
          const isAppearance = url.pathname === dshWorkbenchAppearancePath;
          if (!pluginHandler && !isViewer && !isRestart && !isUpdate && !isAppearance) return viewerError(404, "找不到工作台接口。");
          if (isAppearance && request.method !== "GET") return viewerError(405, "外观请求方法无效。");
          if (isRestart && request.method !== "POST") return viewerError(405, "重启 DSH 需要 POST 请求。");
          if (isUpdate && request.method !== "GET" && request.method !== "POST")
            return viewerError(405, "DSH 更新请求方法无效。");
          if (isViewer && request.method !== "GET" && !(request.method === "PATCH" &&
              /^\/items\/[\da-f-]+\/preference$/i.test(url.pathname.slice(dshResourceViewerPath.length))) &&
              !(request.method === "POST" && /^\/items\/[\da-f-]+\/run$/i.test(url.pathname.slice(dshResourceViewerPath.length))))
            return viewerError(405, "资源请求方法无效。");
          if (request.method !== "GET" && origin !== external(hostLabel).origin)
            return viewerError(403, "无效的工作台来源。");
          try {
            const context = await lookupContext();
            if (!key || !context) return viewerError(401, "工作台访问已失效，请返回 Mothership 重新进入。");
            if (!context.target) return viewerError(503, "工作台正在准备连接。", "NOT_READY");
            // Let the browser's usage deadline govern a slow report, with time for the final authorization check.
            if (url.pathname === dshResourceViewerPath + "/usage")
              server.timeout(request, Math.ceil(dshUsageRequestTimeoutMs / 1000) + 10);
            const binding = { userId: context.actor.userId, workspaceId: context.workspaceId, ...context.scope, instanceId: context.target.instanceId };
            // A second handoff can replace the cookie under an already open tab. Reject its old view before dispatch.
            const scopeTag = pluginBinding(binding);
            const bindingHeader = pluginHandler ? pluginBrowserBindingHeader : dshResourceBindingHeader;
            // Native browser downloads cannot attach a custom header. The digest only pins the session, it never grants access.
            const expected = request.headers.get(bindingHeader) ?? (exportDownload ? url.searchParams.get("binding") : null);
            if ((expected !== null || isExport && (exportDownload || request.method !== "GET") || isRestart || isUpdate || isViewer && request.method !== "GET") && expected !== scopeTag)
              return viewerError(401, "工作台身份已变化，请重新打开页面。");
            if (isUpdate || isRestart) {
              if (isRestart) server.timeout(request, 60);
              const read = () => pool.read(key, hostLabel);
              let result: Response;
              if ("localBinding" in context.target) {
                const session = read();
                if (!session?.login || session.localBinding !== context.target.localBinding) return viewerError(401, "工作台访问已失效。");
                result = await updateLocal(request, context.target.localBinding, session.login, isRestart, () => read() === session);
              } else if (isUpdate) {
                result = await updateDsh(request, context.workspaceId, context.target, () => verifyBinding(binding, read));
              } else {
                result = await restartDsh(context.target);
                if (!await verifyBinding(binding, read))
                  return viewerError(401, "工作台访问已失效，请返回 Mothership 重新进入。");
              }
              const response = viewerResponse(result);
              response.headers.set(bindingHeader, scopeTag);
              return response;
            }
            const response = isAppearance ? await serveWorkbenchAppearance(url.searchParams, binding.userId, options) :
              pluginHandler ? await pluginHandler(request, {
              identity: binding,
              workspaceKind: "localBinding" in context.target ? "local" : "cloud",
              verify: connection => verifyBinding(binding, () => pool.read(key, hostLabel), connection),
              issueProof: uploadId => pool.issueProof(key, hostLabel, uploadId),
              releaseProof: proofId => pool.releaseProof(key, proofId),
            }) : await options.viewer!(request, { ...context, binding: scopeTag,
              workbench: "localBinding" in context.target ? { source: "local", name: context.target.localBinding.workbenchName }
                : { source: "cloud", name: "云端工作台" },
              verify: connection => verifyBinding(binding, () => pool.read(key, hostLabel), connection) });
            const current = await lookupContext();
            if (!current?.target || current.actor.userId !== context.actor.userId || current.scope.memberId !== context.scope.memberId ||
              current.target.instanceId !== context.target.instanceId) {
              await response.body?.cancel();
              if (current && !current.target) return viewerError(503, "工作台正在准备连接。", "NOT_READY");
              return viewerError(401, "工作台访问已失效，请返回 Mothership 重新进入。");
            }
            const reply = viewerResponse(response);
            reply.headers.set(bindingHeader, scopeTag);
            return reply;
          } catch (error) {
            if ((error instanceof IdentityError || error instanceof WorkspaceError) && [401, 403, 404].includes(error.status))
              return viewerError(401, "工作台访问已失效，请返回 Mothership 重新进入。");
            return viewerError(503, isRestart ? "暂时无法核实工作台状态，请稍后重新进入工作台。" : "资源查询暂时不可用，请稍后重试。", "WORKBENCH_LOOKUP_FAILED");
          }
        }
        if (url.searchParams.has("token") || isLocal && !localPathAllowed(url.pathname))
          return new Response("Not found", { status: 404 });
        const lookup = async () => (await lookupContext(true))?.target ?? null;
        try {
          const context = await lookupContext(true);
          const target = context?.target;
          if (!key || !target) return new Response("Return to Mothership to open your workspace", { status: 401 });
          let pluginRpcBody: string | undefined;
          let pluginRpcBinding: PluginWorkspaceIdentity | undefined;
          if (request.method === "POST" && pluginRpc) {
            if (!options.plugins || origin !== external(hostLabel).origin)
              return viewerError(403, "无效的工作台来源。");
            const envelope = await readPluginEnvelope(request, exportRpc ? 64 * 1024 : undefined);
            if (envelope instanceof Response) return envelope;
            pluginRpcBinding = { userId: context.actor.userId, workspaceId: context.workspaceId, ...context.scope, instanceId: target.instanceId };
            if (envelope.binding !== pluginBinding(pluginRpcBinding))
              return viewerError(401, "工作台身份已变化，请重新打开插件页。");
            if (envelope.draft && !await options.plugins.canSubmit?.(pluginRpcBinding))
              return new Response(null, { status: 403 });
            if (exportRpc && !await options.plugins.canExport?.(pluginRpcBinding))
              return new Response(null, { status: 403 });
            if (exportRpc) server.timeout(request, 180);
            pluginRpcBody = envelope.body;
          }
          const upgrading = request.headers.get("upgrade")?.toLowerCase() === "websocket";
          if (upgrading && (url.pathname !== "/api/remote.mux" || origin !== external(hostLabel).origin || opened.size >= 512))
            return new Response("WebSocket unavailable", { status: 403 });
          const protocols = upgrading ? request.headers.get("sec-websocket-protocol")?.split(",").map(value => value.trim()) : undefined;
          const stillBound = () => !pluginRpcBinding || verifyBinding(pluginRpcBinding, () => pool.read(key, hostLabel));
          if ("localBinding" in target) {
            const device = activeDevice(target.localBinding);
            if (device?.dshState !== "ready" || !transport)
              return new Response("Local device is offline or DSH is starting.", { status: 503 });
            if (upgrading) {
              const stream = await transport.stream(device, url, protocols ?? [], request.signal);
              const verify = async () => await lookup().catch(() => null) !== null && !!pool.read(key, hostLabel) && !!activeDevice(target.localBinding);
              if (!await verify()) { stream.close(); return new Response("Workbench access expired", { status: 401 }); }
              const headers = new Headers();
              if (stream.protocol) headers.set("Sec-WebSocket-Protocol", stream.protocol);
              const state: BrowserSocket = { kind: "browser", verify, attach: stream.attach,
                upstream: { readyState: WebSocket.OPEN, bufferedAmount: 0, send: stream.send, close: stream.close } };
              if (server.upgrade(request, { data: state, headers })) return;
              stream.close();
              return new Response("Invalid WebSocket upgrade", { status: 400 });
            }
            if (!await stillBound()) return viewerError(401, "工作台访问已失效。");
            server.timeout(request, 0);
            const headers = new Headers();
            copyRequestHeaders(request.headers, headers);
            const response = await transport.request(device, request, headers, pluginRpcBody ?? request.body);
            const verify = async () => await lookup().catch(() => null) !== null && !!pool.read(key, hostLabel);
            if (!await verify()) { await response.body?.cancel(); return viewerError(401, "工作台访问已失效。"); }
            return relayResponse(guardLocalResponse(response, verify, request.signal), true);
          }
          // A reconnect can land on a replica that never observed the DSH process restart.
          if (upgrading && options.cloudRelease) dshCookies.delete(key);
          let cookie = await dshCookie(key, target);
          if (!cookie) return new Response("DSH is starting. Return to Mothership and retry shortly.", { status: 503 });
          const headers = clusterHeaders(target);
          headers.set("X-Mothership-DSH-Cookie", cookie);
          if (upgrading) {
            const wsUrl = new URL(`/api/v1/sandboxes/${target.instanceId}/ws/3080${url.pathname}${url.search}`, cluster!.url);
            wsUrl.protocol = wsUrl.protocol === "https:" ? "wss:" : "ws:";
            const Client = WebSocket as typeof WebSocket & (new (url: URL, options: { headers: Record<string, string>; protocols?: string[] }) => WebSocket);
            const upstream = new Client(wsUrl, { headers: Object.fromEntries(headers), protocols });
            upstream.binaryType = "arraybuffer";
            const state: BrowserSocket = { kind: "browser", upstream, verify: async () => (await lookup())?.instanceId === target.instanceId };
            upstream.addEventListener("message", ({ data }) => {
              const socket = state.socket;
              if (!socket) return;
              const sent = typeof data === "string" ? socket.sendText(data) :
                data instanceof ArrayBuffer ? socket.sendBinary(data) : 0;
              // Bun returns -1 after queuing a frame under backpressure; its configured buffer limit still applies.
              if (sent === 0 && (typeof data === "string" ? data.length !== 0 : !(data instanceof ArrayBuffer) || data.byteLength !== 0)) socket.close(1013);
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
          copyRequestHeaders(request.headers, headers);
          const init = { method: request.method, headers,
            body: ["GET", "HEAD"].includes(request.method) ? undefined : pluginRpcBody ?? request.body,
            duplex: "half" as const, redirect: "manual" as const, signal: request.signal };
          const upstream = upstreamUrl(target, url.pathname + url.search);
          if (!await stillBound()) return viewerError(401, "工作台访问已失效。");
          let response = await fetch(upstream, init);
          if (!await stillBound()) {
            await response.body?.cancel();
            return viewerError(401, "工作台访问已失效。");
          }
          // Another replica may have applied the update. Discard rejected cookies but never replay a write.
          if (response.status === 401 && dshCookies.get(key)?.cookie === cookie) dshCookies.delete(key);
          if (request.method === "GET" && response.status === 401) {
            cookie = await dshCookie(key, target);
            if (cookie) {
              await response.body?.cancel();
              headers.set("X-Mothership-DSH-Cookie", cookie);
              response = await fetch(upstream, init);
            }
          }
          // Plugin events can stay quiet indefinitely; Bun's default idle timeout otherwise breaks the stream.
          if (response.headers.get("Content-Type")?.toLowerCase().startsWith("text/event-stream")) server.timeout(request, 0);
          return relayResponse(response);
        } catch (error) {
          return new Response("Workspace connection unavailable", { status: error instanceof RelayError ? error.status : 502 });
        }
      },
      websocket: {
        maxPayloadLength: limit, backpressureLimit: limit, closeOnBackpressureLimit: true, idleTimeout: 120,
        open(socket) {
          if (socket.data.kind !== "browser") { transport?.open(socket as ServerWebSocket<DeviceSocketState>); return; }
          socket.data.socket = socket;
          opened.add(socket.data);
          if (socket.data.upstream.readyState !== WebSocket.OPEN) socket.close(1011);
          else socket.data.attach?.(frame => {
            const sent = typeof frame === "string" ? socket.sendText(frame) : socket.sendBinary(frame);
            if (sent === 0 && frame.length !== 0) socket.close(1013);
          }, (code, reason) => socket.close(code, reason));
        },
        message(socket, value) {
          if (socket.data.kind !== "browser") { transport?.message(socket as ServerWebSocket<DeviceSocketState>, value); return; }
          const upstream = socket.data.upstream;
          if (upstream.readyState !== WebSocket.OPEN || upstream.bufferedAmount > limit) { socket.close(1013); return; }
          upstream.send(value);
        },
        drain(socket) {
          if (socket.data.kind !== "browser") transport?.drain({ data: socket.data });
        },
        close(socket, code, reason) {
          if (socket.data.kind !== "browser") { transport?.close(socket as ServerWebSocket<DeviceSocketState>); return; }
          opened.delete(socket.data);
          if (socket.data.attach) socket.data.upstream.close(code, reason);
          else socket.data.upstream.close();
        },
      },
    });
    const timer = setInterval(() => {
      direct?.sweep();
      for (const item of opened) {
        if (item.busy) continue;
        item.busy = true;
        void item.verify().then((valid) => { if (!valid) item.socket?.close(1008); },
          () => item.socket?.close(1011)).finally(() => { item.busy = false; });
      }
    }, 2000);
    timer.unref();
    return { port: host.port, async stop() { clearInterval(timer); transport?.stop(); sessions.close(); await host.stop(true); } };
  }
  return { plugin, start, connectLocal, localHandoff, updateLocal, verifyPluginProof };
}

function copyRequestHeaders(from: Headers, to: Headers) {
  for (const name of ["accept", "content-type", "range", "if-none-match", "if-modified-since"]) {
    const value = from.get(name);
    if (value) to.set(name, value);
  }
}

function relayResponse(response: Response, rawEncoding = false) {
  const outgoing = new Headers(response.headers);
  for (const name of ["set-cookie", "server", "content-length", "connection", "transfer-encoding"]) outgoing.delete(name);
  if (!rawEncoding) outgoing.delete("content-encoding");
  outgoing.set("Cache-Control", "no-store");
  outgoing.set("Referrer-Policy", "no-referrer");
  return new Response(response.body, { status: response.status, headers: outgoing });
}

/** Rechecks the browser login during quiet streams, which can outlive an account sign-out. */
function guardLocalResponse(response: Response, verify: () => Promise<boolean>, signal: AbortSignal) {
  if (!response.body) return response;
  const reader = response.body.getReader();
  let timer: ReturnType<typeof setInterval>;
  let busy = false;
  let ended = false;
  let abort: () => void;
  function stop() {
    ended = true;
    clearInterval(timer);
    signal.removeEventListener("abort", abort);
  }
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      abort = () => {
        if (ended) return;
        stop();
        controller.error(new Error("Local workbench access expired"));
        void reader.cancel().catch(() => {});
      };
      timer = setInterval(() => {
        if (busy || ended) return;
        busy = true;
        void verify().then(ok => { if (!ok) abort(); }, abort).finally(() => { busy = false; });
      }, 2000);
      timer.unref();
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
    },
    async pull(controller) {
      try {
        const next = await reader.read();
        if (ended) return;
        if (next.done) { stop(); controller.close(); }
        else controller.enqueue(next.value);
      } catch (error) { if (!ended) { stop(); controller.error(error); } }
    },
    cancel(reason) { stop(); return reader.cancel(reason); },
  });
  return new Response(body, { status: response.status, headers: response.headers });
}

function localPathAllowed(path: string) {
  try {
    const decoded = decodeURIComponent(path);
    return decoded.startsWith("/") && !decoded.startsWith("//") && !decoded.includes("\\") && !/\p{Cc}/u.test(decoded) &&
      !/^\/(?:_handoff|__mothership)(?:\/|$)/i.test(decoded) &&
      !decoded.split("/").some(segment => segment === "." || segment === "..");
  } catch { return false; }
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

// Keep the plain-text exchange protocol. Only the browser selects the displayed message.
function handoffError(status: number, code: string, message: string) {
  return new Response(message, { status, headers: { "X-Mothership-Error-Code": code, "Cache-Control": "no-store" } });
}

// A separate name per launch avoids races between concurrent tabs on the same workspace.
const handoffCookie = (selector: string) => "mothership-handoff-" + selector;
function handoffCookieHeader(selector: string, proof: string, secure: boolean) {
  return `${handoffCookie(selector)}=${proof}; HttpOnly; SameSite=Strict; Path=/_handoff; Max-Age=${proof ? 60 : 0}${secure ? "; Secure" : ""}`;
}

function handoffPage(returnTo: string | null,
  result: { selector: string; proof: string } | "WORKBENCH_HANDOFF_REQUIRED" | "WORKBENCH_HANDOFF_EXPIRED", secure: boolean) {
  const errorCode = typeof result === "string" ? result : null;
  const destination = JSON.stringify(workbenchReturnPath(returnTo)).replace(/</g, "\\u003c");
  return new Response(`<!doctype html><html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title></title><p id="state" role="status"></p>
<script>
const selector = ${JSON.stringify(typeof result === "string" ? "" : result.selector)};
const lang = new URLSearchParams(location.search).get("lang") === "en" ? "en" : "zh";
history.replaceState(null, "", location.pathname);
const messages = {
  en: {
    title: "Open workspace", connecting: "Connecting to workspace…",
    WORKBENCH_HANDOFF_REQUIRED: "You can’t sign in with this link. Open DSH from My workspace in Mothership.",
    WORKBENCH_HANDOFF_EXPIRED: "This request is no longer valid. Reopen DSH from My workspace in Mothership.",
    NOT_READY: "Workspace is not ready. Try again from Mothership shortly.",
    WORKBENCH_LOOKUP_FAILED: "Could not check workspace status. Try again from Mothership shortly.",
    WORKBENCH_PENDING_LIMIT: "Too many workspace connections. Try again from Mothership later.",
    failed: "Connection failed. Try again from Mothership."
  },
  zh: {
    title: "进入工作台", connecting: "正在连接工作台…",
    WORKBENCH_HANDOFF_REQUIRED: "无法通过此链接登录。请在 Mothership 的「我的工作台」中打开 DSH。",
    WORKBENCH_HANDOFF_EXPIRED: "本次打开请求已失效。请在 Mothership 的「我的工作台」中重新打开 DSH。",
    NOT_READY: "工作台尚未就绪，请稍后返回 Mothership 重试。",
    WORKBENCH_LOOKUP_FAILED: "暂时无法查询工作台状态，请稍后返回 Mothership 重试。",
    WORKBENCH_PENDING_LIMIT: "工作台连接数已达上限，请稍后返回 Mothership 重试。",
    failed: "无法连接工作台，请返回 Mothership 重试。"
  }
}[lang];
document.documentElement.lang = lang === "en" ? "en" : "zh-CN";
document.title = messages.title;
const state = document.getElementById("state");
state.textContent = messages.connecting;
(async () => {
  const errorCode = ${JSON.stringify(errorCode)};
  if (errorCode) { state.textContent = messages[errorCode]; return; }
  const response = await fetch("/_handoff", { method: "POST", body: selector, redirect: "error" });
  if (!response.ok) {
    const code = response.headers.get("X-Mothership-Error-Code");
    state.textContent = code === "INVALID_REQUEST" ? messages.WORKBENCH_HANDOFF_EXPIRED :
      Object.hasOwn(messages, code) ? messages[code] : messages.failed;
    return;
  }
  try {
    sessionStorage.setItem("mothership:handoff-language", lang);
    sessionStorage.setItem(${JSON.stringify(dshWorkbenchContextKey)}, response.headers.get("X-Mothership-Workbench-Context") || "null");
  } catch {}
  location.replace(${destination});
})().catch(() => { state.textContent = messages.failed; });
</script>`, {
    status: errorCode ? 401 : 200,
    headers: { ...(typeof result === "string" ? { "X-Mothership-Error-Code": result }
      : { "Set-Cookie": handoffCookieHeader(result.selector, result.proof, secure) }),
      "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
      "Content-Security-Policy": "default-src 'none'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'" },
  });
}
