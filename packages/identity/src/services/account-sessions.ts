import { parseCookies } from "better-auth/cookies";
import type { createAuthFactory } from "../adapters/better-auth";
import { IdentityError } from "../types";

type Auth = ReturnType<ReturnType<typeof createAuthFactory>>;

/** Restricts device-session operations to signed browser-held sessions and returns metadata only. */
export function createAccountSessionService(auth: Auth) {
  async function available(headers: Headers) {
    const [retained, current] = await Promise.all([auth.api.listDeviceSessions({ headers }), auth.api.getSession({ headers })]);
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
      const { sessions } = await available(request.headers);
      const body = await request.clone().json().catch(() => null) as { email?: unknown } | null;
      if (sessions.length >= 5 && typeof body?.email === "string" &&
        !sessions.some(item => item.user.email.toLowerCase() === (body.email as string).trim().toLowerCase())) {
        throw new IdentityError(409, "最多保留 5 个账号，请先退出一个账号后再添加。");
      }
      return auth.handler(request);
    },
    activate: (request: Request, id: string) => change(request, id, "set-active"),
    revoke: (request: Request, id: string) => change(request, id, "revoke"),
  };
}
