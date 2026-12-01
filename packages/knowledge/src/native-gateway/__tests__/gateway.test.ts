import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import postgres from "postgres";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { eq } from "drizzle-orm";
import { createIdentityModule } from "@mothership/identity";
import { platformAdmin } from "@mothership/identity/db";
import { createKnowledgeNativeGateway } from "../index";

const consoleOrigin = "http://localhost:3000";
const nativeOrigin = "http://localhost:39980";
const serviceKey = "test-native-service-credential";
const path = "/api/knowledge-native/authorize";
const url = process.env.MOTHERSHIP_TEST_DATABASE_URL;

test("the exact X-API-Key admits machine requests without browser cookies or Origin", async () => {
  const gateway = createKnowledgeNativeGateway({ identity: { actor: async () => null }, serviceKey, consoleOrigin, nativeOrigin });
  const send = (key: string) => gateway.handle(new Request(consoleOrigin + path, {
    headers: { "X-API-Key": key, "X-Mothership-Native-Method": "POST" },
  }));
  expect((await send(serviceKey)).status).toBe(204);
  expect((await send("incorrect-service-credential")).status).toBe(401);
  expect((await send(serviceKey + "-other")).status).toBe(401);
  expect((await gateway.handle(new Request(consoleOrigin + path, { headers: { Authorization: "Bearer native-jwt" } }))).status).toBe(401);
});

test("gateway configuration rejects missing keys and malformed origins without returning credentials", () => {
  for (const config of [{ serviceKey: "" }, { consoleOrigin: "https://user:secret@example.test" }, { nativeOrigin: "http://localhost:39980/path" }]) {
    let failure: unknown;
    try { createKnowledgeNativeGateway({ identity: { actor: async () => null }, serviceKey, consoleOrigin, nativeOrigin, ...config }); } catch (error) { failure = error; }
    expect(failure).toBeInstanceOf(Error);
    expect(String(failure)).not.toContain(serviceKey);
  }
});

describe.skipIf(!url)("native gateway with real identity sessions", () => {
  let admin: ReturnType<typeof postgres>;
  let client: ReturnType<typeof postgres>;
  let db: PostgresJsDatabase;
  let identity: ReturnType<typeof createIdentityModule>;
  let gateway: ReturnType<typeof createKnowledgeNativeGateway>;
  let databaseName: string;
  let cookie: string;
  let ownerCookie: string;
  let userId: string;
  const password = "native gateway identity password";
  let address = 10;
  const identityRequest = (route: string, body: object, cookie?: string, method = "POST") => identity.plugin.handle(new Request(consoleOrigin + route, {
    method, body: JSON.stringify(body), headers: { "Content-Type": "application/json", Origin: consoleOrigin,
      "X-Forwarded-For": `192.0.2.${address++}`, ...(cookie ? { Cookie: cookie } : {}) },
  }));
  const signIn = async (email: string) => {
    const response = await identityRequest("/api/auth/sign-in/email", { email, password });
    expect(response.status).toBe(200);
    return response.headers.getSetCookie().map(header => header.split(";")[0]).join("; ");
  };
  const authorize = (headers: Record<string, string> = {}) => gateway.handle(new Request(consoleOrigin + path, {
    headers: { Cookie: cookie, "X-Mothership-Native-Method": "GET", ...headers },
  }));
  beforeAll(async () => {
    admin = postgres(url!);
    databaseName = "mothership_native_gate_test_" + crypto.randomUUID().replaceAll("-", "");
    await admin.unsafe(`CREATE DATABASE ${databaseName}`);
    const isolated = new URL(url!); isolated.pathname = "/" + databaseName;
    client = postgres(isolated.href, { onnotice() {} }); db = drizzle(client);
    await migrate(db, { migrationsFolder: new URL("../../../../../app/drizzle/", import.meta.url).pathname });
    identity = createIdentityModule({ db, baseURL: consoleOrigin, secret: "native-gate-test-identity-long-secret" });
    userId = await identity.bootstrapAdmin({ email: "native-gate@example.test", name: "Native administrator", password });
    await identity.bootstrapAdmin({ email: "native-owner@example.test", name: "Owner", password });
    cookie = await signIn("native-gate@example.test"); ownerCookie = await signIn("native-owner@example.test");
    gateway = createKnowledgeNativeGateway({ identity, serviceKey, consoleOrigin, nativeOrigin });
  });
  afterAll(async () => {
    await client?.end();
    if (databaseName) await admin.unsafe(`DROP DATABASE ${databaseName}`);
    await admin?.end();
  });

  test("active administrators may navigate and same-origin native browser writes are admitted", async () => {
    expect((await authorize()).status).toBe(204);
    expect((await authorize({ "X-Mothership-Native-Method": "POST", "X-Mothership-Native-Origin": nativeOrigin })).status).toBe(204);
    expect((await authorize({ "X-Mothership-Native-Method": "DELETE", "X-Mothership-Native-Origin": nativeOrigin })).status).toBe(204);
  });

  test("browser writes require native Origin and untrusted Origin cannot use existing administrator cookies", async () => {
    for (const origin of ["", "null", consoleOrigin, "https://attacker.example"]) {
      expect((await authorize({ "X-Mothership-Native-Method": "POST", "X-Mothership-Native-Origin": origin })).status).toBe(403);
    }
    expect((await authorize({ "X-Mothership-Native-Origin": "https://attacker.example" })).status).toBe(403);
    expect((await authorize({ "X-Mothership-Native-Method": "INVALID" })).status).toBe(403);
  });

  test("a retained native JWT cannot replace a Mothership session and no access check redirects APIs", async () => {
    const response = await authorize({ Cookie: "", Authorization: "Bearer still-valid-native-jwt" });
    expect(response.status).toBe(401);
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("X-Mothership-Login")).toBe(consoleOrigin + "/knowledge");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });

  test("downgraded administrators immediately lose native access with old cookies while service calls remain admitted", async () => {
    await db.delete(platformAdmin).where(eq(platformAdmin.userId, userId));
    expect((await authorize()).status).toBe(403);
    expect((await authorize({ "X-API-Key": serviceKey, Cookie: "", "X-Mothership-Native-Method": "POST" })).status).toBe(204);
    await db.insert(platformAdmin).values({ userId });
  });

  test("suspension and sign-out invalidate old cookies at the native access boundary", async () => {
    const suspended = await identityRequest(`/api/users/${userId}`, { active: false }, ownerCookie, "PATCH");
    expect(suspended.status).toBe(200);
    expect((await authorize()).status).toBe(401);
    expect((await authorize({ "X-API-Key": serviceKey, Cookie: "" })).status).toBe(204);
    expect((await identityRequest(`/api/users/${userId}`, { active: true }, ownerCookie, "PATCH")).status).toBe(200);
    cookie = await signIn("native-gate@example.test");
    expect((await authorize()).status).toBe(204);
    expect((await identityRequest("/api/auth/sign-out", {}, cookie)).status).toBe(200);
    expect((await authorize()).status).toBe(401);
  });

  test.skipIf(process.env.MOTHERSHIP_TEST_NATIVE_NGINX !== "1")("the deployed nginx template guards native UI and API requests and preserves write Origin checks", async () => {
    const container = "mothership-native-gate-test-" + crypto.randomUUID();
    let activeGateway: ReturnType<typeof createKnowledgeNativeGateway> | undefined;
    let forwarded = 0;
    const authServer = Bun.serve({ hostname: "0.0.0.0", port: 0,
      fetch: request => activeGateway?.handle(request) ?? new Response(null, { status: 503 }) });
    const frontend = Bun.serve({ hostname: "0.0.0.0", port: 0, async fetch(request) {
      forwarded++;
      const url = new URL(request.url);
      if (url.pathname === "/api/v1/auth/oidc/callback") return new Response(null, {status:302,headers:{Location:nativeOrigin+(url.searchParams.has("error")?"/#oidc_error=denied":"/#oidc_result=fixture")}});
      return Response.json({ method: request.method, body: await request.text(), path: new URL(request.url).pathname });
    } });
    const docker = async (...args: string[]) => {
      const process = Bun.spawn(["docker", ...args], { stdout: "pipe", stderr: "pipe" });
      const [output, failure, status] = await Promise.all([new Response(process.stdout).text(), new Response(process.stderr).text(), process.exited]);
      if (status !== 0) throw new Error("Docker gateway test failed: " + failure);
      return output.trim();
    };
    try {
      await docker("run", "--detach", "--rm", "--name", container, "--add-host", "host.docker.internal:host-gateway",
        "--publish", "127.0.0.1::80", "--env", `MOTHERSHIP_AUTH_ORIGIN=http://host.docker.internal:${authServer.port}`,
        "--env", `WEKNORA_FRONTEND_UPSTREAM=host.docker.internal:${frontend.port}`,
        "--env", "NGINX_ENVSUBST_FILTER=^(MOTHERSHIP_AUTH_ORIGIN|WEKNORA_FRONTEND_UPSTREAM)$",
        "--volume", new URL("../../../../../deploy/knowledge/nginx.conf.template", import.meta.url).pathname + ":/etc/nginx/templates/default.conf.template:ro",
        "nginx:1.28-alpine");
      const port = Number((await docker("port", container, "80/tcp")).split(":").at(-1));
      const address = `http://127.0.0.1:${port}`;
      const browserOrigin = `http://localhost:${port}`;
      activeGateway = createKnowledgeNativeGateway({ identity, serviceKey, consoleOrigin, nativeOrigin: browserOrigin, oidcEnabled: true });
      cookie = await signIn("native-gate@example.test");
      let ready = false;
      for (let attempt = 0; attempt < 40; attempt++) {
        try { await fetch(address + "/api/ready", { redirect: "manual" }); ready = true; break; } catch {}
        await Bun.sleep(100);
      }
      expect(ready).toBe(true);
      const send = (route: string, options: { method?: string; headers?: Record<string, string>; body?: string } = {}) => fetch(address + route, { redirect: "manual", ...options });
      const before = forwarded;
      const denied = await send("/api/v1/auth/me", { headers: { Accept: "text/html" } });
      expect(denied.status).toBe(401);
      expect(denied.headers.get("location")).toBeNull();
      const navigation = await send("/platform/knowledge-bases", { headers: { Accept: "text/html" } });
      expect(navigation.status).toBe(302);
      expect(navigation.headers.get("location")).toBe(consoleOrigin + "/knowledge");
      expect((await send("/api/v1/auth/me", { headers: { Authorization: "Bearer retained-native-jwt" } })).status).toBe(401);
      expect(forwarded).toBe(before);
      expect((await send("/api/v1/auth/me", { headers: { Cookie: cookie } })).status).toBe(200);
      const beforeLaunch = forwarded;
      const libraryId = "9b541cf8-46c3-4f90-9917-fd98ed834491";
      const launch = await send("/mothership/knowledge/" + libraryId, { headers: { Cookie: cookie } });
      expect(launch.status).toBe(200);
      expect(await launch.text()).toContain("/platform/knowledge-bases/" + libraryId);
      expect(forwarded).toBe(beforeLaunch);
      expect((await send("/mothership/knowledge/" + libraryId)).status).toBe(401);
      const launchCookie = launch.headers.getSetCookie().find(value => value.startsWith("ms_knowledge_launch="))?.split(";")[0];
      expect(launchCookie).toBeDefined();
      const callbackCookie = cookie + "; " + launchCookie;
      const success = await send("/api/v1/auth/oidc/callback?code=fixture", {headers:{Cookie:callbackCookie}});
      expect(success.headers.getSetCookie().join(";")).toContain(launchCookie!.replace("ms_knowledge_launch=", "ms_knowledge_result=") + ":success");
      const failure = await send("/api/v1/auth/oidc/callback?error=denied", {headers:{Cookie:callbackCookie}});
      expect(failure.headers.getSetCookie().join(";")).toContain(launchCookie!.replace("ms_knowledge_launch=", "ms_knowledge_result=") + ":error");
      const accepted = await send("/api/v1/knowledge-bases", { method: "POST", body: "test-body", headers: { Cookie: cookie, Origin: browserOrigin } });
      expect(accepted.status).toBe(200);
      expect(await accepted.json()).toEqual({ method: "POST", body: "test-body", path: "/api/v1/knowledge-bases" });
      const beforeWrites = forwarded;
      expect((await send("/api/v1/knowledge-bases", { method: "POST", body: "blocked", headers: { Cookie: cookie } })).status).toBe(403);
      expect((await send("/api/v1/knowledge-bases", { method: "POST", body: "blocked", headers: { Cookie: cookie, Origin: "http://attacker.example",
        "X-Mothership-Native-Origin": browserOrigin, "X-Mothership-Native-Method": "GET" } })).status).toBe(403);
      expect(forwarded).toBe(beforeWrites);
      expect((await send("/api/v1/knowledge-bases", { method: "POST", body: "machine", headers: { "X-API-Key": serviceKey } })).status).toBe(200);
      await db.delete(platformAdmin).where(eq(platformAdmin.userId, userId));
      expect((await send("/api/v1/auth/me", { headers: { Cookie: cookie } })).status).toBe(403);
      await db.insert(platformAdmin).values({ userId });
      authServer.stop(true);
      expect((await send("/api/v1/auth/me", { headers: { Cookie: cookie } })).status).toBe(500);
    } finally {
      await docker("rm", "--force", container).catch(() => {});
      authServer.stop(true); frontend.stop(true);
    }
  }, 30000);
});
