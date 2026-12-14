import { setUserRole, syncAuthorization } from "@mothership/authorization";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { SQL } from "bun";
import { drizzle } from "drizzle-orm/bun-sql";
import { migrate } from "drizzle-orm/bun-sql/migrator";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { eq } from "drizzle-orm";
import { createIdentityModule, type IdentityOidcConfig } from "../index";
import { oauthAccessToken, session, user, verification } from "../../db/schema";

const baseURL = "http://localhost";
const secret = "oidc-tests-identity-secret-long-enough";
const oidc = { clientId: "weknora", clientSecret: "oidc-tests-client-secret-long-enough", trustedHttpOrigin: "http://weknora.local", redirectURI: "http://weknora.local/api/v1/auth/oidc/callback" };
const native = "http://100.64.0.10:39980";
const internalClient = { ...oidc, trustedHttpOrigin: native, redirectURI: native + "/api/v1/auth/oidc/callback" };
const password = "oidc test password";
const verifier = "a".repeat(43);
const challenge = Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))).toString("base64url");
const url = process.env.MOTHERSHIP_TEST_DATABASE_URL;

function moduleWith(config?: IdentityOidcConfig) {
  return createIdentityModule({ db: drizzle.mock() as unknown as PostgresJsDatabase, baseURL, secret, oidc: config });
}

test("OIDC is disabled by default and does not expose protocol or registration routes", async () => {
  const identity = moduleWith();
  for (const path of ["/.well-known/openid-configuration", "/jwks", "/oauth2/authorize", "/oauth2/register", "/token"]) {
    expect((await identity.plugin.handle(new Request(baseURL + "/api/auth" + path))).status).toBe(404);
  }
});

test("enabled discovery advertises only the fixed authorization code client protocol", async () => {
  const identity = moduleWith(oidc);
  const response = await identity.plugin.handle(new Request(baseURL + "/api/auth/.well-known/openid-configuration"));
  expect(response.status).toBe(200);
  const discovery = await response.json();
  expect(discovery.issuer).toBe("http://localhost/api/auth");
  expect(discovery.authorization_endpoint).toBe("http://localhost/api/auth/oauth2/authorize");
  expect(discovery.grant_types_supported).toEqual(["authorization_code"]);
  expect(discovery.scopes_supported).toEqual(["openid", "profile", "email"]);
  expect(discovery.id_token_signing_alg_values_supported).toEqual(["RS256"]);
  expect(discovery.token_endpoint_auth_methods_supported).toEqual(["client_secret_post"]);
  expect(discovery.registration_endpoint).toBeUndefined();
  for (const path of ["/oauth2/register", "/oauth2/consent", "/oauth2/endsession", "/token"]) {
    expect((await identity.plugin.handle(new Request(baseURL + "/api/auth" + path, { method: "POST" }))).status).toBe(404);
  }
});

test("invalid client configuration fails without revealing the supplied secret", () => {
  for (const config of [{ ...oidc, redirectURI: "https://attacker.example/callback" }, { ...oidc, clientId: "" }, { ...oidc, clientSecret: "private-secret" }]) {
    let failure: unknown;
    try { moduleWith(config); } catch (error) { failure = error; }
    expect(failure).toBeInstanceOf(Error);
    expect(String(failure)).not.toContain(config.clientSecret);
  }
});

test("HTTP callbacks require the precise approved origin and a literal callback path", () => {
  expect(() => moduleWith(internalClient)).not.toThrow();
  for (const trustedHttpOrigin of [undefined, "*", "http://100.64.0.10", "http://100.64.0.10:39981"])
    expect(() => moduleWith({ ...internalClient, trustedHttpOrigin })).toThrow("Invalid identity OIDC");
  for (const redirectURI of [internalClient.redirectURI + "?", internalClient.redirectURI + "#",
    internalClient.redirectURI.replace("//", "//@"), internalClient.redirectURI.replace("/api", "/a/../api")])
    expect(() => moduleWith({ ...internalClient, redirectURI })).toThrow("Invalid identity OIDC");
});

describe.skipIf(!url)("OIDC with isolated PostgreSQL", () => {
  const baseURL = "http://100.64.0.10:5173";
  const oidc = internalClient;
  let admin: SQL;
  let sql: SQL;
  let db: PostgresJsDatabase;
  let databaseName: string;
  let identity: ReturnType<typeof createIdentityModule>;
  let adminId: string;
  let secondId: string;
  let cookie: string;
  let secondCookie: string;
  let memberCookie: string;
  let ip = 1;
  const request = (path: string, opts: { cookie?: string; body?: URLSearchParams | object; method?: string; headers?: Record<string, string> } = {}) => {
    const body = opts.body instanceof URLSearchParams ? opts.body.toString() : opts.body === undefined ? undefined : JSON.stringify(opts.body);
    return identity.plugin.handle(new Request(baseURL + path, { method: opts.method ?? (body ? "POST" : "GET"), body,
      headers: { Origin: baseURL, "X-Forwarded-For": `192.0.2.${ip++}`, ...(body ? { "Content-Type": opts.body instanceof URLSearchParams ? "application/x-www-form-urlencoded" : "application/json" } : {}),
        ...(opts.cookie ? { Cookie: opts.cookie } : {}), ...opts.headers } }));
  };
  const signIn = async (email: string) => {
    const response = await request("/api/auth/sign-in/email", { body: { email, password } });
    expect(response.status).toBe(200);
    return response.headers.getSetCookie().map(value => value.split(";")[0]).join("; ");
  };
  const authorize = (activeCookie = cookie, changes: Record<string, string> = {}) => request("/api/auth/oauth2/authorize?" + new URLSearchParams({
    client_id: oidc.clientId, redirect_uri: oidc.redirectURI, response_type: "code", scope: "openid profile email", state: "weknora-browser-state", nonce: "weknora-browser-nonce",
    code_challenge: challenge, code_challenge_method: "S256", ...changes,
  }), { cookie: activeCookie });
  const code = async (activeCookie = cookie) => {
    const response = await authorize(activeCookie);
    expect(response.status).toBe(302);
    const callback = new URL(response.headers.get("location")!);
    expect(callback.origin + callback.pathname).toBe(oidc.redirectURI);
    expect(callback.searchParams.get("state")).toBe("weknora-browser-state");
    expect(callback.searchParams.get("code")).toBeTruthy();
    return callback.searchParams.get("code")!;
  };
  const token = (authorizationCode: string, changes: Record<string, string> = {}) => request("/api/auth/oauth2/token", { body: new URLSearchParams({
    grant_type: "authorization_code", client_id: oidc.clientId, client_secret: oidc.clientSecret, redirect_uri: oidc.redirectURI, code: authorizationCode, code_verifier: verifier, ...changes,
  }) });

  beforeAll(async () => {
    admin = new SQL(url!);
    databaseName = "mothership_oidc_test_" + crypto.randomUUID().replaceAll("-", "");
    await admin.unsafe(`CREATE DATABASE ${databaseName}`);
    const isolated = new URL(url!); isolated.pathname = "/" + databaseName;
    sql = new SQL(isolated.href);
    const database = drizzle(sql);
    await migrate(database, { migrationsFolder: new URL("../../../../app/drizzle/", import.meta.url).pathname });
    db = database as unknown as PostgresJsDatabase;
    await syncAuthorization(db);
    identity = createIdentityModule({ db, baseURL, secret, oidc });
    adminId = await identity.bootstrapAdmin({ email: "oidc-admin@example.test", name: "First administrator", password });
    secondId = await identity.bootstrapAdmin({ email: "oidc-second@example.test", name: "Second administrator", password });
    const invite = await request("/api/invitations", { cookie: await signIn("oidc-admin@example.test"), body: { email: "oidc-member@example.test" } });
    const invitation = await invite.json() as { token: string };
    const registration = await request("/api/invitations/accept", { body: { token: invitation.token, name: "Member", password } });
    expect(registration.status).toBe(200);
    cookie = await signIn("oidc-admin@example.test");
    secondCookie = await signIn("oidc-second@example.test");
    memberCookie = await signIn("oidc-member@example.test");
  });
  afterAll(async () => {
    await sql?.close();
    if (databaseName) await admin.unsafe(`DROP DATABASE ${databaseName}`);
    await admin?.close();
  });

  test("only active platform administrators may authorize the static client with S256 PKCE", async () => {
    expect((await authorize("")).status).toBe(401);
    expect((await authorize(memberCookie)).status).toBe(403);
    const invalidQueries: Record<string, string>[] = [{ client_id: "other" }, { redirect_uri: oidc.redirectURI + "?next=evil" }, { scope: "openid email offline_access" }, { code_challenge: "" }, { code_challenge_method: "plain" }, { response_type: "token" }];
    for (const patch of invalidQueries) {
      expect((await authorize(cookie, patch)).status).toBe(400);
    }
    await db.update(user).set({ active: false }).where(eq(user.id, adminId));
    expect((await authorize()).status).toBe(401);
    await db.update(user).set({ active: true }).where(eq(user.id, adminId));
  });

  test("authorization codes are single use and token identity remains the initiating administrator", async () => {
    const authorizationCode = await code();
    const response = await token(authorizationCode);
    expect(response.status).toBe(200);
    const result = await response.json() as { access_token: string; id_token: string; refresh_token?: string };
    expect(result.refresh_token).toBeUndefined();
    const claims = JSON.parse(Buffer.from(result.id_token.split(".")[1]!, "base64url").toString());
    expect(claims.sub).toBe(adminId);
    expect(claims.email).toBe("oidc-admin@example.test");
    expect(claims.iss).toBe(baseURL + "/api/auth");
    expect(claims.aud).toBe(oidc.clientId);
    expect(claims.nonce).toBe("weknora-browser-nonce");
    expect((await token(authorizationCode)).status).toBe(401);
    const info = await request("/api/auth/oauth2/userinfo", { cookie: secondCookie, headers: { Authorization: "Bearer " + result.access_token } });
    expect((await info.json()).sub).toBe(adminId);
    expect((await request("/api/auth/oauth2/token", { body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: "ignored", client_id: oidc.clientId, client_secret: oidc.clientSecret }) })).status).toBe(400);
    const jwks = await (await request("/api/auth/jwks")).json();
    const key = await crypto.subtle.importKey("jwk", jwks.keys[0], { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    const pieces = result.id_token.split(".");
    expect(await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, Buffer.from(pieces[2]!, "base64url"), new TextEncoder().encode(pieces[0] + "." + pieces[1]))).toBe(true);
  });

  test("invalid verifier and callback cannot exchange an authorization code", async () => {
    const issued = await code();
    for (const redirect_uri of [oidc.redirectURI.replace("http:", "https:"), oidc.redirectURI.replace("39980", "39981"),
      oidc.redirectURI.replace(".10:", ".11:"), oidc.redirectURI + "/", oidc.redirectURI + "#", oidc.redirectURI + "?",
      oidc.redirectURI.replace("//", "//user@")]) {
      expect((await authorize(cookie, { redirect_uri })).status).toBe(400);
      expect((await token(issued, { redirect_uri })).status).toBe(400);
    }
    expect((await token(await code(), { code_verifier: "b".repeat(43) })).status).toBe(401);
    expect((await token(await code(), { redirect_uri: "http://attacker.local/callback" })).status).toBe(400);
    expect((await token(await code(), { client_secret: "wrong" })).status).toBe(401);
    expect((await token(await code(), { client_id: "unknown" })).status).toBe(400);
  });

  test("concurrent code exchanges issue only one token and expired protocol state is rejected", async () => {
    const sharedCode = await code();
    const responses = await Promise.all([token(sharedCode), token(sharedCode)]);
    expect(responses.map(response => response.status).sort()).toEqual([200, 401]);
    const expired = await code();
    await db.update(verification).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(verification.identifier, expired));
    expect((await token(expired)).status).toBe(401);
    const result = await (await token(await code())).json() as { access_token: string };
    await db.update(oauthAccessToken).set({ accessTokenExpiresAt: new Date(Date.now() - 1000) }).where(eq(oauthAccessToken.accessToken, result.access_token));
    expect((await request("/api/auth/oauth2/userinfo", { headers: { Authorization: "Bearer " + result.access_token } })).status).toBe(401);
  });

  test("switching retained browser accounts preserves an issued code and authorizes the new active subject", async () => {
    const jar = new Map<string, string>();
    const browserCookie = () => [...jar].map(([name, value]) => `${name}=${value}`).join("; ");
    const send = async (path: string, body?: object) => {
      const response = await request(path, { cookie: browserCookie(), body });
      for (const header of response.headers.getSetCookie()) {
        const pair = header.split(";")[0]!; const delimiter = pair.indexOf("=");
        if (/max-age=0(?:;|$)/i.test(header)) jar.delete(pair.slice(0, delimiter));
        else jar.set(pair.slice(0, delimiter), pair.slice(delimiter + 1));
      }
      return response;
    };
    expect((await send("/api/auth/sign-in/email", { email: "oidc-admin@example.test", password })).status).toBe(200);
    expect((await send("/api/auth/sign-in/email", { email: "oidc-second@example.test", password })).status).toBe(200);
    const retained = await (await send("/api/account-sessions")).json() as { id: string; userId: string }[];
    const oldSubjectCode = await code(browserCookie());
    const first = retained.find(value => value.userId === adminId)!;
    expect((await send(`/api/account-sessions/${first.id}/activate`, {})).status).toBe(200);
    expect((await (await send("/api/me")).json()).userId).toBe(adminId);
    const oldResult = await (await token(oldSubjectCode)).json() as { id_token: string };
    expect(JSON.parse(Buffer.from(oldResult.id_token.split(".")[1]!, "base64url").toString()).sub).toBe(secondId);
    const newResult = await (await token(await code(browserCookie()))).json() as { id_token: string };
    expect(JSON.parse(Buffer.from(newResult.id_token.split(".")[1]!, "base64url").toString()).sub).toBe(adminId);
  });

  test("revocation between authorization and exchange rejects the code", async () => {
    const authorizationCode = await code(secondCookie);
    await setUserRole(db, secondId, null);
    expect((await token(authorizationCode)).status).toBe(401);
    await setUserRole(db, secondId, "platform_admin");
    const logoutCode = await code(secondCookie);
    await request("/api/auth/sign-out", { cookie: secondCookie, body: {} });
    expect((await token(logoutCode)).status).toBe(401);
    secondCookie = await signIn("oidc-second@example.test");
  });

  test("userinfo rejects a downgraded, disabled or signed-out source identity", async () => {
    const response = await token(await code(secondCookie));
    const result = await response.json() as { access_token: string };
    const info = () => request("/api/auth/oauth2/userinfo", { headers: { Authorization: "Bearer " + result.access_token } });
    expect((await info()).status).toBe(200);
    await setUserRole(db, secondId, null);
    expect((await info()).status).toBe(401);
    await setUserRole(db, secondId, "platform_admin");
    await db.update(user).set({ active: false }).where(eq(user.id, secondId));
    expect((await info()).status).toBe(401);
    await db.update(user).set({ active: true }).where(eq(user.id, secondId));
    await db.delete(session).where(eq(session.userId, secondId));
    expect((await info()).status).toBe(401);
  });
});

test("even a matching trust parameter cannot register a wildcard callback", () => {
  const trustedHttpOrigin = "http://*.example.internal";
  expect(() => moduleWith({ ...oidc, trustedHttpOrigin, redirectURI: trustedHttpOrigin + "/api/v1/auth/oidc/callback" })).toThrow();
});
