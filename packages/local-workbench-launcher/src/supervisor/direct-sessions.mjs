import { randomBytes } from "node:crypto";
import { encoded, uuid } from "../transport/platform.mjs";

const maxAge = 12 * 60 * 60_000;
const grace = 30_000;
const denied = { status: 401 };
const unavailable = { status: 503 };

/** A browser key never doubles as a control-channel credential. Only confirmed grants can open streams. */
export function directSessions(identity, request, monotonic = () => performance.now()) {
  const entries = new Map();
  let closed = false;

  async function call(action, token) {
    try {
      const result = await request(action, token);
      if ([200, 401, 403].includes(result?.status)) return result;
    } catch { /* A transport failure cannot prove revocation or renew a lease. */ }
    return unavailable;
  }

  function disconnect(entry) {
    clearInterval(entry.interval);
    clearTimeout(entry.deadline);
    entry.version++;
    entry.checking = undefined;
    for (const close of entry.streams) close();
    entry.streams.clear();
  }

  function remove(entry) {
    entries.delete(entry.key);
    disconnect(entry);
  }

  function read(key) {
    const entry = entries.get(key);
    if (!entry) return;
    const now = Date.now();
    if (entry.pending?.until <= now) entry.pending = undefined;
    if (entry.active && (entry.active.expiresAt <= now || entry.active.deadline <= monotonic())) {
      entry.active = undefined;
      disconnect(entry);
    }
    if (!entry.active && !entry.pending) return remove(entry);
    if (entry.streams.size && entry.verified + grace <= monotonic()) disconnect(entry);
    return entry;
  }

  // This timer runs independently of control RPCs. A late response cannot rescue a previous set of streams.
  function arm(entry) {
    clearTimeout(entry.deadline);
    if (!entry.streams.size) return;
    // Login expiry is absolute. Clock corrections must never extend an established lease.
    const remaining = Math.min(entry.active.expiresAt - Date.now(),
      Math.min(entry.active.deadline, entry.verified + grace) - monotonic());
    entry.deadline = setTimeout(() => {
      if (read(entry.key) === entry && entry.streams.size) arm(entry);
    }, Math.max(0, Math.ceil(remaining)));
  }

  async function verify(entry, action) {
    const { version, active } = entry;
    const result = await call(action, active.session);
    if (read(entry.key)?.active !== active) return denied;
    if (result.status === 401 || result.status === 403) {
      remove(entry);
      return result;
    }
    if (entry.version !== version || result.status !== 200) return unavailable;
    entry.verified = monotonic();
    arm(entry);
    return result;
  }

  function check(entry) {
    if (entry.checking) return entry.checking;
    const checking = verify(entry, "check").finally(() => {
      if (entry.checking === checking) entry.checking = undefined;
    });
    return entry.checking = checking;
  }

  async function redeem(hostLogin, key, ticket) {
    const grant = await call("redeem", ticket);
    if (grant.status !== 200) return grant;
    const { session, loginRef, expiresAt, context } = grant;
    const { workspaceId, organizationId, userId, originId } = context ?? {};
    if (closed || !encoded(session, 24) || !/^[0-9a-f]{32}$/.test(loginRef) || loginRef !== hostLogin ||
        !Number.isSafeInteger(expiresAt) || expiresAt <= Date.now() ||
        workspaceId !== identity.workbenchId || originId !== identity.instanceId ||
        !uuid(organizationId) || !uuid(userId)) return denied;

    let entry = read(key);
    if (entry && entry.loginRef !== hostLogin) return denied;
    if (!entry) {
      for (const id of entries.keys()) read(id);
      if (closed || entries.size >= 128) return unavailable;
      entry = { key: randomBytes(24).toString("base64url"), loginRef, version: 0, streams: new Set() };
      entries.set(entry.key, entry);
    }
    // Reopening replaces a lost handoff. The old page can never confirm its successor.
    const now = Date.now();
    entry.pending = { session, nonce: randomBytes(24).toString("base64url"),
      until: Math.min(expiresAt, now + 60_000), context: { workspaceId, organizationId, userId, originId, mode: "local" } };
    return { status: 200, key: entry.key, nonce: entry.pending.nonce };
  }

  async function confirm(hostLogin, key, nonce, lang = "zh") {
    const entry = read(key);
    if (!entry || entry.loginRef !== hostLogin || !encoded(nonce, 24)) return denied;
    const { pending, active } = entry;
    if (!pending) {
      if (active.nonce !== nonce) return denied;
      const result = await check(entry);
      return result.status === 200 ? { status: 200, context: active.context } : result;
    }
    if (pending.nonce !== nonce) return denied;
    const result = await call("confirm", pending.session);
    if (read(key)?.pending !== pending) return denied;
    if (result.status !== 503) entry.pending = undefined;
    if (result.status !== 200) return result;
    const { session, expiresAt } = result;
    if (!encoded(session, 24) || !Number.isSafeInteger(expiresAt) || expiresAt <= Date.now()) return denied;
    // A second tab may confirm a fresh ticket but receive the existing platform session.
    if (entry.active?.session !== session) {
      if (entry.active) disconnect(entry);
      entry.active = { session, context: pending.context };
    }
    entry.active.lang = lang;
    entry.active.nonce = nonce;
    entry.verified = monotonic();
    entry.active.expiresAt = expiresAt;
    entry.active.deadline = Math.min(entry.active.deadline ?? Infinity, entry.verified + Math.min(maxAge, expiresAt - Date.now()));
    arm(entry);
    return { status: 200, context: pending.context };
  }

  async function authorize(hostLogin, key, proxy) {
    const entry = read(key);
    if (!entry?.active || entry.loginRef !== hostLogin) return denied;
    const result = await (proxy ? verify(entry, "proxy") : check(entry));
    if (result.status !== 200) return result;
    const version = entry.version;
    return { ...result, lang: entry.active?.lang, watch(close) {
      if (!read(key)?.active || entry.version !== version) return;
      if (!entry.streams.size) {
        entry.interval = setInterval(() => {
          if (read(key)?.active && entry.streams.size) void check(entry);
        }, 2000);
      }
      entry.streams.add(close);
      arm(entry);
      return () => {
        entry.streams.delete(close);
        if (!entry.streams.size) {
          clearInterval(entry.interval);
          clearTimeout(entry.deadline);
        }
      };
    } };
  }

  return { redeem, confirm, authorize, close() {
    closed = true;
    for (const entry of entries.values()) remove(entry);
  } };
}
