import { Elysia } from "elysia";
import type { createSessionReader } from "../adapters/session-reader";

const cookieName = (cookie: string) => cookie.slice(0, cookie.indexOf("="));

/** Forwards identity renewal from all assembled routes without overriding account mutations. */
export function createSessionCookieRoutes(reader: ReturnType<typeof createSessionReader>) {
  return new Elysia({ name: "mothership.identity.session-cookies" })
    .mapResponse({ as: "global" }, ({ request, response, set }) => {
      const pending = reader.takeCookies(request.headers);
      // Sign-out may have read a legacy session with no retained Cookie to explicitly clear.
      if (!pending.length || request.headers.get("X-Mothership-Session-Refresh") !== "1" ||
        new URL(request.url).pathname === "/api/auth/sign-out") return;
      const raw = set.headers["set-cookie"];
      const outgoing = Array.isArray(raw) ? raw : raw ? [String(raw)] : [];
      const explicit = [...outgoing, ...(response instanceof Response ? response.headers.getSetCookie() : [])];
      const replaced = new Set(explicit.map(cookieName));
      const cookies = pending.filter(cookie => !replaced.has(cookieName(cookie)));
      if (!cookies.length) return;
      if (response instanceof Response) {
        // Elysia otherwise drops set.headers Cookies when a Response already sets its own.
        const headers = new Headers(response.headers);
        for (const cookie of cookies) headers.append("set-cookie", cookie);
        headers.set("Cache-Control", "no-store");
        return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
      }
      set.headers["set-cookie"] = [...outgoing, ...cookies];
      set.headers["Cache-Control"] = "no-store";
    });
}
