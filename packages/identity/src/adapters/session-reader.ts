import type { createAuthFactory } from "./better-auth";

type Auth = ReturnType<ReturnType<typeof createAuthFactory>>;

/** Keeps session Cookie updates with the HTTP request that triggered the identity read. */
export function createSessionReader(auth: Auth) {
  const pending = new WeakMap<Headers, Map<string, string>>();
  return {
    /** Preserves Cookie updates when authentication uses the shared or a transaction-bound adapter. */
    async read(headers: Headers, context = auth) {
      const result = await context.api.getSession({ headers, returnHeaders: true });
      const cookies = result.headers.getSetCookie();
      if (cookies.length) {
        const updates = pending.get(headers) ?? new Map<string, string>();
        for (const cookie of cookies) updates.set(cookie.slice(0, cookie.indexOf("=")), cookie);
        pending.set(headers, updates);
      }
      return result.response;
    },
    /** Consumes only this request's updates after its final response has been chosen. */
    takeCookies(headers: Headers) {
      const cookies = [...(pending.get(headers)?.values() ?? [])];
      pending.delete(headers);
      return cookies;
    },
  };
}
