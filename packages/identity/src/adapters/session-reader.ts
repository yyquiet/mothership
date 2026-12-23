import type { createAuthFactory } from "./better-auth";

type Auth = ReturnType<ReturnType<typeof createAuthFactory>>;

/** Keep only the current login and its refresh opt-out when persisting a workbench session. */
export function createWorkbenchCookieReader(auth: Auth) {
  return async (header: string) => {
    const { sessionToken, dontRememberToken } = (await auth.$context).authCookies;
    const pairs = header.split(/;\s*/);
    const current = pairs.filter(pair => pair.startsWith(sessionToken.name + "="));
    if (current.length !== 1) throw new Error("Missing or ambiguous workbench login");
    return [...current, ...pairs.filter(pair => pair.startsWith(dontRememberToken.name + "="))].join("; ");
  };
}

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
