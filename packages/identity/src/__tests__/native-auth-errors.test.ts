import { expect, spyOn, test } from "bun:test";
import { DrizzleQueryError } from "drizzle-orm/errors";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { createAuthFactory } from "../adapters/better-auth";
import { createIdentityModule } from "../index";
import { createIdentityRoutes } from "../routes/identity";

const baseURL = "https://identity.invalid";
const secret = "identity-native-test-only-" + crypto.randomUUID();
const oidc = { clientId: "fixture", clientSecret: crypto.randomUUID(), redirectURI: "https://client.invalid/api/v1/auth/oidc/callback" };
const email = "private-marker@example.test";
function failQuery(): never {
  throw new DrizzleQueryError("select private_query where token=$1", [email, "PrivateToken"], new Error("private-cause"));
}

// Inspect every console argument, including better-call's independent stderr fallback.
async function capture(run: () => Promise<Response>) {
  const logs: string[] = [];
  const collect = (...args: unknown[]) => { logs.push(args.map(value => typeof value === "string" ? value : Bun.inspect(value)).join(" ")); };
  const spies = [spyOn(console, "error"), spyOn(console, "warn"), spyOn(console, "log"), spyOn(console, "info")];
  for (const spy of spies) spy.mockImplementation(collect);
  try {
    const response = await run();
    expect(logs.join("\n")).not.toMatch(/private|example\.test|SERVER_ERROR:|Failed query|node_modules/i);
    return { response, logs };
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
}

async function checkInternal(run: () => Promise<Response>, operation: string, body: object, category = "database") {
  const { response, logs } = await capture(run);
  expect(response.status).toBe(500);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const requestId = response.headers.get("x-request-id");
  expect(requestId).toBeTruthy();
  expect(logs.map(line => JSON.parse(line))).toContainEqual({ event: "IDENTITY_INTERNAL_ERROR", operation, category, status: 500, requestId });
  expect(await response.json()).toEqual(body);
}

test("OIDC repository exceptions are native server_error responses, with a safe matching trace", async () => {
  const db = { select: failQuery } as unknown as PostgresJsDatabase;
  const { plugin } = createIdentityModule({ baseURL, secret, oidc, db });
  const token = "/api/auth/oauth2/token", userInfo = "/api/auth/oauth2/userinfo";
  const send = (path: string, init?: RequestInit) => plugin.handle(new Request(baseURL + path, init));
  await checkInternal(() => send(token, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ grant_type: "authorization_code", client_id: oidc.clientId, redirect_uri: oidc.redirectURI, code: "PrivateToken" }),
  }), token, { error: "server_error" });
  await checkInternal(() => send(userInfo + "?state=PrivateToken", { headers: { authorization: "Bearer PrivateToken" } }),
    userInfo, { error: "server_error" });
  const broken = createIdentityModule({ baseURL, secret, oidc, db: {
    select() { throw new Error("private-cause"); },
  } as unknown as PostgresJsDatabase });
  await checkInternal(() => broken.plugin.handle(new Request(baseURL + userInfo, { headers: { authorization: "Bearer PrivateToken" } })),
    userInfo, { error: "server_error" }, "unexpected");
  for (const [response, status, error] of [
    [await send(userInfo), 401, "invalid_token"],
    [await send(token, { method: "POST", body: "{}" }), 400, "invalid_request"],
    [await send("/api/auth/oauth2/authorize"), 400, "invalid_request"],
  ] as const) {
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ error });
  }
});

test("real Better Auth keeps credential failures native and never logs email, SQL, parameters or stack", async () => {
  const login = "/api/auth/sign-in/email";
  const signIn = (fail: boolean) => {
    // Only replace the database and the outer device lock. Use the installed adapter, router and logger.
    const db = { select() {
      if (fail) failQuery();
      return { from: () => ({ where: () => ({ limit: () => [] }) }) };
    } } as unknown as PostgresJsDatabase;
    const auth = createAuthFactory({ baseURL, secret })(db);
    type Inputs = Parameters<typeof createIdentityRoutes>;
    const { core } = createIdentityRoutes({} as Inputs[0], auth, { signIn: auth.handler } as Inputs[2]);
    return core.handle(new Request(baseURL + login, { method: "POST", headers: {
      "content-type": "application/json", origin: baseURL, "x-forwarded-for": "192.0.2.1",
    }, body: JSON.stringify({ email, password: "private-password" }) }));
  };
  const { response, logs } = await capture(() => signIn(false));
  expect(response.status).toBe(401);
  expect((await response.json()).code).toBe("INVALID_EMAIL_OR_PASSWORD");
  expect(logs).toContain(JSON.stringify({ event: "BETTER_AUTH_ERROR" }));
  await checkInternal(() => signIn(true), login, { error: "Internal server error", code: "INTERNAL_ERROR" });
});
