import { parseCookies } from "better-auth/cookies";
import type { createAuthFactory } from "../adapters/better-auth";
import { IdentityError } from "../types";
import type { createIdentityTransaction } from "../repositories/identity";
import type { createSessionReader } from "../adapters/session-reader";

type Auth = ReturnType<ReturnType<typeof createAuthFactory>>;

/** Restricts device-session operations to signed browser-held sessions and returns metadata only. */
export function createAccountSessionService(auth: Auth, transaction: ReturnType<typeof createIdentityTransaction>, authFor: ReturnType<typeof createAuthFactory>,
  reader: ReturnType<typeof createSessionReader>) {
  async function available(headers: Headers, context = auth) {
    const [retained, current] = await Promise.all([context.api.listDeviceSessions({ headers }), reader.read(headers, context)]);
    const sessions = [...retained];
    if (current && !sessions.some(item => item.user.id === current.user.id)) sessions.push(current);
    return { sessions, current };
  }
  async function change(request: Request, id: string, action: "set-active" | "revoke") {
    const { sessions, current } = await available(request.headers);
    const target = sessions.find(item => item.session.id === id);
    if (!target) throw new IdentityError(404, "此账号登录已过期，请重新添加账号。");
    const headers = new Headers(request.headers);
    if (current?.session.id === target.session.id) {
      // A legacy active cookie proves the same session even before its first retained-cookie write.
      const { authCookies } = await auth.$context;
      const signed = parseCookies(headers.get("cookie") ?? "").get(authCookies.sessionToken.name);
      if (signed) headers.set("cookie", `${headers.get("cookie")}; ${authCookies.sessionToken.name}_multi-${target.session.token.toLowerCase()}=${signed}`);
    }
    headers.set("content-type", "application/json");
    const response = await auth.handler(new Request(new URL(`/api/auth/multi-session/${action}`, request.url), {
      method: "POST", headers, body: JSON.stringify({ sessionToken: target.session.token }),
    }));
    const outgoing = new Headers({ "Cache-Control": "no-store" });
    for (const cookie of response.headers.getSetCookie()) outgoing.append("set-cookie", cookie);
    if (!response.ok) {
      const body = await response.json().catch(() => null) as { message?: string } | null;
      return Response.json({ error: body?.message ?? "账号操作失败，请重试。" }, { status: response.status, headers: outgoing });
    }
    return Response.json({ ok: true }, { headers: outgoing });
  }
  return {
    async list(headers: Headers) {
      const { sessions, current } = await available(headers);
      return sessions.map(({ session, user }) => ({ id: session.id, userId: user.id, name: user.name, email: user.email,
        active: session.userId === current?.user.id }));
    },
    async signIn(request: Request) {
      if (request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
        throw new IdentityError(415, "登录接口仅接受 JSON 请求。");
      }
      const proof = await available(request.headers);
      const body = await request.clone().json().catch(() => null) as { email?: unknown } | null;
      async function authenticate(context: Auth) {
        const { sessions } = await available(request.headers, context);
        if (sessions.length >= 5 && typeof body?.email === "string" &&
          !sessions.some(item => item.user.email.toLowerCase() === (body.email as string).trim().toLowerCase())) {
          throw new IdentityError(409, "最多保留 5 个账号，请先退出一个账号后再添加。");
        }
        return context.handler(request);
      }
      const key = proof.sessions.length ? proof.current?.session.id ?? proof.sessions.map(item => item.session.id).sort().join(":") : undefined;
      return transaction(async (repository, connection) => {
        if (key && !await repository.tryDeviceLock(key)) throw new IdentityError(409, "另一个标签页正在变更账号，请稍后重试。", "ACCOUNT_BUSY");
        // Share the device transaction so suspension serializes session creation without nesting pool connections.
        if (typeof body?.email === "string") await repository.accountByEmail(body.email, true);
        // Reuse the locking connection; an exhausted pool must not wait on its own authentication reads.
        return authenticate(authFor(connection));
      });
    },
    activate: (request: Request, id: string) => change(request, id, "set-active"),
    revoke: (request: Request, id: string) => change(request, id, "revoke"),
    deactivate: (request: Request) => auth.handler(new Request(new URL("/api/auth/multi-session/deactivate", request.url), {
      method: "POST", headers: request.headers, body: "{}",
    })),
  };
}
