import { afterAll, afterEach, beforeAll, expect, setSystemTime, test } from "bun:test";
import { Elysia } from "elysia";
import { createIdentityModule, IdentityError } from "@mothership/identity";
import { session } from "@mothership/identity/db";
import { eq } from "drizzle-orm";
import { createApp } from "../app";
import { openDatabase } from "../db/database";
import { temporaryDatabase } from "./temporary-database";

const url = process.env.MOTHERSHIP_TEST_DATABASE_URL;
const admin = url ? openDatabase(url).client : undefined;
let isolated: Awaited<ReturnType<typeof temporaryDatabase>>;
const day = 86_400_000;
const password = "session renewal integration password";
type Account = { id: string; userId: string; name: string; active: boolean };
let address = 1;

beforeAll(async () => { if (admin) isolated = await temporaryDatabase(url!, admin); });
afterEach(() => setSystemTime());
afterAll(async () => { if (isolated) await isolated[Symbol.asyncDispose](); await admin?.end(); });

/** Exercises real identity routes with browser-enforced Cookie lifetimes. */
async function fixture(remember: { alpha?: boolean; beta?: boolean } = {}) {
  const started = Date.now();
  const identity = createIdentityModule({ db: isolated.db, baseURL: "http://localhost", secret: "session-renewal-integration-secret" });
  const features = new Elysia()
    .get("/feature/identity", async ({ request }) => identity.actor(request.headers))
    .get("/feature/response", async ({ request }) => {
      const actor = await identity.actor(request.headers);
      return Response.json(actor, { headers: { "Set-Cookie": "feature=retained; Path=/; HttpOnly" } });
    })
    .get("/feature/denied", async ({ request }) => {
      await identity.actor(request.headers);
      throw new IdentityError(403, "Feature access denied");
    });
  const app = createApp(identity.plugin, features);
  const jar = new Map<string, { value: string; expires: number }>();
  const cookieHeader = () => {
    for (const [name, cookie] of jar) if (cookie.expires <= Date.now()) jar.delete(name);
    return [...jar].map(([name, cookie]) => `${name}=${cookie.value}`).join("; ");
  };
  const send = async (path: string, method = "GET", body?: unknown, account?: string) => {
    const response = await app.handle(new Request(`http://localhost${path}`, { method,
      headers: { Cookie: cookieHeader(), Origin: "http://localhost", "Content-Type": "application/json",
        "X-Mothership-Session-Refresh": "1",
        "X-Forwarded-For": `192.0.2.${address++}`, ...(account ? { "X-Mothership-Account": account } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }));
    for (const cookie of response.headers.getSetCookie()) {
      const pair = cookie.split(";")[0]!, index = pair.indexOf("=");
      const maxAge = /max-age=([\d.]+)/i.exec(cookie)?.[1];
      if (maxAge === "0") jar.delete(pair.slice(0, index));
      else jar.set(pair.slice(0, index), { value: pair.slice(index + 1),
        expires: maxAge ? Date.now() + Number(maxAge) * 1000 : Infinity });
    }
    return response;
  };
  const users = ["Alpha", "Beta"].map(name => ({ name, email: `${name}-${crypto.randomUUID()}@example.test`, password }));
  for (const user of users) await identity.bootstrapAdmin(user);
  expect((await send("/api/auth/sign-in/email", "POST", { ...users[0], rememberMe: remember.alpha })).status).toBe(200);
  const originalCookie = cookieHeader();
  expect((await send("/api/auth/sign-in/email", "POST", { ...users[1], rememberMe: remember.beta })).status).toBe(200);
  const list = async () => (await (await send("/api/account-sessions")).json()) as Account[];
  const accounts = await list();
  const alpha = accounts.find(account => account.name === "Alpha")!, beta = accounts.find(account => account.name === "Beta")!;
  const advance = (days: number) => setSystemTime(started + days * day);
  return { identity, app, send, list, alpha, beta, originalCookie, cookieHeader, advance, jar };
}

for (const [path, status] of [["/api/me", 200], ["/api/account-sessions", 200], ["/api/auth/get-session", 200],
  ["/feature/identity", 200], ["/feature/response", 200], ["/feature/denied", 403]] as const) {
  test.skipIf(!admin)(`${path} delivers renewal to the browser and retains the account after switching away`, async () => {
    const browser = await fixture();
    expect((await browser.send(`/api/account-sessions/${browser.alpha.id}/activate`, "POST", {})).status).toBe(200);
    browser.advance(6);
    const response = await browser.send(path);
    expect(response.status).toBe(status);
    expect(response.headers.getSetCookie().length).toBeGreaterThanOrEqual(2);
    expect((await browser.send(`/api/account-sessions/${browser.beta.id}/activate`, "POST", {})).status).toBe(200);
    expect((await browser.send("/api/me")).status).toBe(200);
    browser.advance(7.1);
    expect((await browser.list()).map(account => account.name).sort()).toEqual(["Alpha", "Beta"]);
    expect((await browser.send(`/api/account-sessions/${browser.alpha.id}/activate`, "POST", {})).status).toBe(200);
    expect((await (await browser.send("/api/me")).json() as { userId: string }).userId).toBe(browser.alpha.userId);
    if (path === "/feature/response") expect(browser.jar.get("feature")?.value).toBe("retained");
  });
}

test.skipIf(!admin)("switching refreshes an existing retained Cookie to the renewed database lifetime", async () => {
  const browser = await fixture();
  browser.advance(6);
  // A server-side identity check can already have renewed the row without a browser response.
  expect((await browser.identity.actor(new Headers({ Cookie: browser.originalCookie })))?.userId).toBe(browser.alpha.userId);
  expect((await browser.send(`/api/account-sessions/${browser.alpha.id}/activate`, "POST", {})).status).toBe(200);
  expect((await browser.send(`/api/account-sessions/${browser.beta.id}/activate`, "POST", {})).status).toBe(200);
  browser.advance(7.1);
  expect((await browser.list()).map(account => account.name).sort()).toEqual(["Alpha", "Beta"]);
  expect((await (await browser.send("/api/me")).json() as { userId: string }).userId).toBe(browser.beta.userId);
});

test.skipIf(!admin)("active-account renewal does not extend an idle retained account", async () => {
  const browser = await fixture();
  browser.advance(6);
  expect((await browser.send("/api/me")).status).toBe(200);
  browser.advance(7.1);
  expect((await browser.list()).map(account => account.name)).toEqual(["Beta"]);
  expect((await browser.send(`/api/account-sessions/${browser.alpha.id}/activate`, "POST", {})).status).toBe(404);
});

test.skipIf(!admin)("console reads synchronize Cookies after a server-only identity read already renewed the row", async () => {
  const browser = await fixture();
  browser.advance(6);
  expect((await browser.identity.actor(new Headers({ Cookie: browser.cookieHeader() })))?.userId).toBe(browser.beta.userId);
  expect((await browser.send("/api/me")).status).toBe(200);
  browser.advance(7.1);
  expect((await browser.send("/api/me")).status).toBe(200);
  expect((await browser.list()).map(account => account.name)).toEqual(["Beta"]);
});

test.skipIf(!admin)("identity reads outside the console transport do not write browser session Cookies", async () => {
  const browser = await fixture();
  browser.advance(6);
  const response = await browser.app.handle(new Request("http://localhost/feature/identity", {
    headers: { Cookie: browser.cookieHeader(), "Sec-Fetch-Mode": "navigate" },
  }));
  expect(response.status).toBe(200);
  expect(response.headers.getSetCookie()).toEqual([]);
});

test.skipIf(!admin)("an expired session cannot be revived by renewal or activation", async () => {
  const browser = await fixture();
  await isolated.db.update(session).set({ expiresAt: new Date(0) }).where(eq(session.id, browser.beta.id));
  const response = await browser.send("/api/me");
  expect(response.status).toBe(401);
  expect(response.headers.getSetCookie().every(cookie => /max-age=0(?:;|$)/i.test(cookie))).toBe(true);
  expect((await browser.list()).map(account => account.name)).toEqual(["Alpha"]);
  expect((await browser.send(`/api/account-sessions/${browser.beta.id}/activate`, "POST", {})).status).toBe(404);
});

test.skipIf(!admin)("logout takes precedence over renewal even for a legacy active Cookie", async () => {
  const browser = await fixture();
  for (const name of browser.jar.keys()) if (name.includes("_multi-")) browser.jar.delete(name);
  browser.advance(6);
  const response = await browser.send("/api/auth/sign-out", "POST", {}, browser.beta.userId);
  expect(response.status).toBe(200);
  expect(response.headers.getSetCookie().every(cookie => /max-age=0(?:;|$)/i.test(cookie))).toBe(true);
  expect((await browser.send("/api/me")).status).toBe(401);
  expect(await browser.list()).toEqual([]);
});

test.skipIf(!admin)("password rotation overrides pending renewal and preserves the other account", async () => {
  const browser = await fixture();
  const oldCookie = browser.cookieHeader();
  browser.advance(6);
  expect((await browser.send("/api/auth/change-password", "POST", { currentPassword: password,
    newPassword: "rotated session renewal password", revokeOtherSessions: true }, browser.beta.userId)).status).toBe(200);
  expect(await browser.identity.actor(new Headers({ Cookie: oldCookie }))).toBeNull();
  const accounts = await browser.list();
  const replacement = accounts.find(account => account.name === "Beta")!;
  expect(replacement.id).not.toBe(browser.beta.id);
  expect((await browser.send(`/api/account-sessions/${browser.alpha.id}/activate`, "POST", {})).status).toBe(200);
  expect((await browser.send(`/api/account-sessions/${replacement.id}/activate`, "POST", {})).status).toBe(200);
  expect((await (await browser.send("/api/me")).json() as { userId: string }).userId).toBe(browser.beta.userId);
});

for (const rememberMe of [undefined, true]) {
  test.skipIf(!admin)(`remembered login (${rememberMe ?? "default"}) stays persistent after a session-only account`, async () => {
    const browser = await fixture({ alpha: false, beta: rememberMe });
    expect((await browser.send("/api/me")).status).toBe(200);
    const active = browser.jar.get("better-auth.session_token")!;
    expect(Number.isFinite(active.expires)).toBe(true);
    expect(active.expires).toBeGreaterThan(Date.now());
    const retained = [...browser.jar].find(([name, cookie]) => name.includes("_multi-") && cookie.value === active.value)![1];
    expect(Number.isFinite(retained.expires)).toBe(true);
    expect(retained.expires).toBeGreaterThan(Date.now());
  });
}

test.skipIf(!admin)("session-only login stays session-only when its Cookies are synchronized", async () => {
  const browser = await fixture({ beta: false });
  expect((await browser.send("/api/me")).status).toBe(200);
  expect(browser.jar.get("better-auth.session_token")!.expires).toBe(Infinity);
});
