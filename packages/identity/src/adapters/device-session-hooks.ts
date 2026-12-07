import { createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { parseCookies } from "better-auth/cookies";

/** Bridges pre-plugin sessions and removes expired retained cookies before the plugin counts slots. */
export function createDeviceSessionHooks() {
  const pending = new WeakMap<Request, { expired: string[]; previous?: { userId: string; token: string; expiresAt: number } }>();
  return {
    before: createAuthMiddleware(async ctx => {
      if (!["/sign-in/email", "/change-password"].includes(ctx.path ?? "") || !ctx.request) return;
      const cookie = ctx.context.authCookies.sessionToken;
      const cookies = parseCookies(ctx.headers?.get("cookie") ?? "");
      const expired: string[] = [];
      for (const name of cookies.keys()) {
        if (!name.startsWith(cookie.name + "_multi-")) continue;
        const token = await ctx.getSignedCookie(name, ctx.context.secret);
        const record = token ? await ctx.context.internalAdapter.findSession(token) : null;
        if (!record || record.session.expiresAt.getTime() <= Date.now()) { expired.push(name); cookies.delete(name); }
      }
      if (expired.length) ctx.headers?.set("cookie", [...cookies].map(([name, value]) => `${name}=${value}`).join("; "));
      const current = await getSessionFromCtx(ctx);
      pending.set(ctx.request, { expired, previous: current ? { userId: current.user.id, token: current.session.token,
        expiresAt: current.session.expiresAt.getTime() } : undefined });
    }),
    after: createAuthMiddleware(async ctx => {
      const cookie = ctx.context.authCookies.sessionToken;
      const replacement = ctx.context.newSession;
      const consoleRead = ctx.path === "/get-session" && ctx.headers?.get("X-Mothership-Session-Refresh") === "1";
      const current = replacement ?? (consoleRead ? ctx.context.session : null);
      if (current && current.session.expiresAt.getTime() > Date.now() && (consoleRead || ctx.path === "/multi-session/set-active")) {
        // Server-only workbench reads may already have renewed the row, so synchronize even without a newSession.
        const dontRemember = await ctx.getSignedCookie(ctx.context.authCookies.dontRememberToken.name, ctx.context.secret);
        const attributes = { ...cookie.attributes,
          maxAge: dontRemember ? undefined : Math.max(0, Math.floor((current.session.expiresAt.getTime() - Date.now()) / 1000)) };
        if (consoleRead) await ctx.setSignedCookie(cookie.name, current.session.token, ctx.context.secret, attributes);
        // multiSession skips existing retained Cookies during renewal and activation.
        await ctx.setSignedCookie(`${cookie.name}_multi-${current.session.token.toLowerCase()}`, current.session.token,
          ctx.context.secret, attributes);
      }
      const saved = ctx.request && pending.get(ctx.request);
      if (!saved) return;
      pending.delete(ctx.request!);
      for (const name of saved.expired) ctx.setCookie(name, "", { ...cookie.attributes, maxAge: 0 });
      const previous = saved.previous;
      if (replacement) {
        // Better Auth keeps the previous account's global opt-out flag across remembered sign-ins.
        if (ctx.path === "/sign-in/email" && ctx.body?.rememberMe !== false) {
          const remember = ctx.context.authCookies.dontRememberToken;
          ctx.setCookie(remember.name, "", { ...remember.attributes, maxAge: 0 });
        }
        // Password rotation can invalidate the old row before multiSession counts its cookie at capacity.
        await ctx.setSignedCookie(`${cookie.name}_multi-${replacement.session.token.toLowerCase()}`, replacement.session.token,
          ctx.context.secret, { ...cookie.attributes, maxAge: Math.max(0, Math.floor((replacement.session.expiresAt.getTime() - Date.now()) / 1000)) });
        if (previous?.userId === replacement.user.id && previous.token !== replacement.session.token) {
          ctx.setCookie(`${cookie.name}_multi-${previous.token.toLowerCase()}`, "", { ...cookie.attributes, maxAge: 0 });
        }
      }
      // Only a different successful login needs to retain the old identity. Re-login replaces its own session.
      if (previous && ctx.context.newSession && previous.userId !== ctx.context.newSession.user.id) {
        await ctx.setSignedCookie(`${cookie.name}_multi-${previous.token.toLowerCase()}`, previous.token,
          ctx.context.secret, { ...cookie.attributes, maxAge: Math.max(0, Math.floor((previous.expiresAt - Date.now()) / 1000)) });
      }
    }),
  };
}
