import { createHmac, randomBytes } from "node:crypto";
import type { WorkbenchLoginAnchor } from "@mothership/identity";
import type { ActiveDevice, LocalBinding } from "@mothership/workbenches";
import { sameLocalBinding } from "./local-transport";
import type { createWorkbenchSessions } from "./sessions";

type Dependencies = {
  current(binding: LocalBinding): ActiveDevice | null;
  authorize(binding: LocalBinding, login: WorkbenchLoginAnchor, verified: (expiresAt?: Date) => void): Promise<boolean>;
  origin(host: string): string;
};
type Operation = {
  binding: LocalBinding;
  login: WorkbenchLoginAnchor;
  identityCookie: string;
  connectionId: string;
  port: number;
  deadline: number;
  ticket: string;
  loginRef: string;
  status: "pending" | "confirmed" | "cancelled";
  session?: string;
  expires?: number;
  key?: string;
};
type Permit = { operation: Operation; expires: number; connectionId: string };
type Reply = {
  status: number;
  session?: string;
  loginRef?: string;
  expiresAt?: number;
  context?: { workspaceId: string; organizationId: string; originId: string; userId: string; mode: "local" };
  proxyOrigin?: string;
  permit?: string;
};
const random = () => randomBytes(24).toString("base64url");
const capacity = 2048;
const denied = { status: 401 };

/** Keeps device handles, browser relay cookies and disposable enterprise API permits in separate namespaces. */
export function createDirectAccess(sessions: ReturnType<typeof createWorkbenchSessions>, deps: Dependencies, now = Date.now) {
  const operations = new Map<string, Operation>();
  const tickets = new Map<string, Operation>();
  const handles = new Map<string, Operation>();
  const confirmed = new Map<string, Operation>();
  const permits = new Map<string, Permit>();
  const salt = randomBytes(32);

  function release(op: Operation) {
    tickets.delete(op.ticket);
    if (op.session) handles.delete(op.session);
    if (confirmed.get(op.loginRef) === op) confirmed.delete(op.loginRef);
    if (op.key) sessions.direct.revoke(op.key);
    if (op.status === "pending") op.status = "cancelled";
  }

  function sweep() {
    const at = now();
    for (const [id, op] of operations) {
      if (op.deadline > at) continue;
      operations.delete(id);
      if (!op.key) release(op);
    }
    for (const op of handles.values()) if (op.expires! <= at) release(op);
    for (const [id, permit] of permits) if (permit.expires <= at) permits.delete(id);
  }

  function valid(op: Operation, device: ActiveDevice) {
    if (!sameLocalBinding(op.binding, device) || deps.current(op.binding)?.connectionId !== device.connectionId ||
        op.status === "cancelled" || device.signal.aborted) return false;
    if (op.status === "pending") return op.deadline > now() && device.connectionId === op.connectionId &&
      device.direct?.port === op.port && device.dshState === "ready";
    // A reconnect on the same binding can resume only after a fresh login check.
    return op.expires! > now() && handles.get(op.session!) === op;
  }

  async function request(device: ActiveDevice, action: "redeem" | "confirm" | "check" | "proxy", token: string): Promise<Reply> {
    const source = action === "redeem" ? tickets : handles;
    const op = source.get(token);
    if (!op || !valid(op, device)) return denied;
    let loginExpiry = Infinity;
    const allowed = await deps.authorize(op.binding, op.login, expiresAt => {
      if (expiresAt) loginExpiry = expiresAt.getTime();
    });
    if (!allowed || loginExpiry <= now()) {
      release(op);
      return denied;
    }
    // Cancellation, a second redemption or a device replacement can win during authorization.
    if (source.get(token) !== op || !valid(op, device)) return denied;
    const { workspaceId, organizationId, userId, originId } = op.binding;
    if (action === "redeem") {
      sweep();
      if (handles.size >= capacity) return { status: 503 };
      tickets.delete(token);
      op.session = random();
      op.expires = Math.min(loginExpiry, now() + 12 * 60 * 60_000);
      handles.set(op.session, op);
      return { status: 200, session: op.session, loginRef: op.loginRef, expiresAt: op.expires,
        context: { workspaceId, organizationId, userId, originId, mode: "local" } };
    }
    if (action === "confirm") {
      // Reopening the same login must not allocate another 12-hour gateway session.
      // A repeated confirmation can use its short-lived original handle until the receipt expires.
      let active = confirmed.get(op.loginRef);
      if (active && active.expires! <= now()) {
        release(active);
        active = undefined;
      }
      if (!active) {
        if (op.status !== "pending") return denied;
        const key = sessions.direct.create({ workspaceId, organizationId, userId, localBinding: op.binding,
          identityCookie: op.identityCookie, login: op.login }, op.expires!);
        if (!key) return { status: 503 };
        op.key = key;
        active = op;
        confirmed.set(op.loginRef, op);
      }
      op.status = "confirmed";
      return { status: 200, session: active.session, expiresAt: active.expires };
    }
    if (!op.key || op.status !== "confirmed") return denied;
    if (action !== "proxy") return { status: 200 };
    if (permits.size >= capacity) sweep();
    if (permits.size >= capacity) return { status: 503 };
    const permit = random();
    permits.set(permit, { operation: op, connectionId: device.connectionId, expires: now() + 10_000 });
    return { status: 200, proxyOrigin: deps.origin("l-" + originId), permit };
  }

  return {
    request, sweep,
    issue(binding: LocalBinding, login: WorkbenchLoginAnchor, identityCookie: string, device: ActiveDevice) {
      sweep();
      const port = device.direct?.port;
      if (!port || operations.size >= capacity || tickets.size + handles.size >= capacity) return null;
      const operationId = crypto.randomUUID();
      const ticket = random();
      // Cookies are shared across ports. A new console login needs a distinct loopback host
      // so stale tabs cannot pick up the newly issued cookie after logout.
      const loginRef = createHmac("sha256", salt).update(binding.originId).update(binding.credentialEpoch)
        .update(login.id).update(login.tokenDigest).digest("hex").slice(0, 32);
      const op: Operation = { binding, login, loginRef, identityCookie, connectionId: device.connectionId,
        port, deadline: now() + 60_000, ticket, status: "pending" };
      operations.set(operationId, op);
      tickets.set(ticket, op);
      return { operationId, ticket, loginRef };
    },
    operation(binding: LocalBinding, login: WorkbenchLoginAnchor, id: string, cancel: boolean) {
      const op = operations.get(id);
      if (!op || op.login.id !== login.id || op.login.tokenDigest !== login.tokenDigest ||
          !sameLocalBinding(op.binding, binding)) return null;
      if (op.status === "pending" && (cancel || op.deadline <= now())) release(op);
      return op.status;
    },
    consume(token: string, host: string) {
      const permit = permits.get(token);
      if (!permit) return null;
      permits.delete(token);
      const op = permit.operation;
      const current = deps.current(op.binding);
      if (!current || current.connectionId !== permit.connectionId || permit.expires <= now() ||
          host !== "l-" + op.binding.originId || !valid(op, current)) return null;
      return op.key ?? null;
    },
  };
}
