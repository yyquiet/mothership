import { expect, test } from "bun:test";
import { createAccountSessionService } from "../services/account-sessions";
import { createIdentityRoutes } from "../routes/identity";
import { IdentityError } from "../types";
import { DrizzleQueryError } from "drizzle-orm/errors";

test("native login sanitizes rejected database reads but keeps public prechecks and Better Auth responses", async () => {
  type Dependencies = Parameters<typeof createIdentityRoutes>;
  const queryFailure = new DrizzleQueryError("select private_marker where email = $1", ["private@example.test"], new Error("secret"));
  const service = { actor: async () => { throw queryFailure; } } as unknown as Dependencies[0];
  const login = async (signIn: Dependencies[2]["signIn"], expected = false) => {
    const { core } = createIdentityRoutes(service, {} as Dependencies[1], { signIn } as Dependencies[2]);
    return core.handle(new Request("http://localhost/api/auth/sign-in/email", {
      method: "POST", headers: { "Content-Type": "application/json", ...(expected ? { "X-Mothership-Account": "previous" } : {}) },
      body: "{}",
    }));
  };
  for (const response of [
    await login(async () => { throw queryFailure; }),
    await login(async () => Response.json({}), true),
    await login(async () => { throw new IdentityError(500, "secret"); }),
  ]) {
    expect(response.status).toBe(500);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("X-Request-Id")).toBeTruthy();
    expect(await response.json()).toEqual({ code: "INTERNAL_ERROR", error: "Internal server error" });
  }
  const conflict = await login(async () => { throw new IdentityError(409, "Busy", "ACCOUNT_BUSY"); });
  expect(conflict.status).toBe(409);
  expect(await conflict.json()).toEqual({ code: "ACCOUNT_BUSY", error: "Busy" });
  const native = await login(async () => Response.json({ code: "INVALID_EMAIL_OR_PASSWORD" },
    { status: 401, headers: { "Set-Cookie": "expired=; Max-Age=0" } }));
  expect(native.status).toBe(401);
  expect(native.headers.getSetCookie()).toEqual(["expired=; Max-Age=0"]);
  expect(await native.json()).toEqual({ code: "INVALID_EMAIL_OR_PASSWORD" });
});

test("account operations keep cookie expiry and status without forwarding native messages or recovery codes", async () => {
  type Dependencies = Parameters<typeof createAccountSessionService>;
  for (const [status, native, code] of [
    [401, "INVALID_SESSION_TOKEN", "ACCOUNT_SESSION_EXPIRED"], [401, "UNKNOWN", "UNAUTHENTICATED"],
    [403, "ACCOUNT_CHANGED", "PERMISSION_DENIED"], [409, "ACCOUNT_CHANGED", "ACCOUNT_SESSION_FAILED"],
    [429, "UNKNOWN", "RATE_LIMITED"], [503, "ACCOUNT_BUSY", "ACCOUNT_SESSION_FAILED"],
  ] as const) {
    const auth = {
      api: { listDeviceSessions: async () => [{ session: { id: "retained", token: "private-token" }, user: { id: "user" } }] },
      handler: async () => Response.json({ message: "private-marker", code: native, extra: "private-token" },
        { status, headers: { "Set-Cookie": "retained=; Max-Age=0", "Retry-After": "30" } }),
    } as unknown as Dependencies[0];
    const unused = () => { throw new Error("Unexpected sign-in"); };
    const reader = { read: async () => null, takeCookies: () => [] };
    const service = createAccountSessionService(auth, unused, unused, reader);
    const request = new Request("http://localhost/api/account-sessions");
    for (const response of [await service.activate(request, "retained"), await service.revoke(request, "retained"),
      await service.deactivate(request)]) {
      expect(response.status).toBe(status);
      expect(response.headers.getSetCookie()).toEqual(["retained=; Max-Age=0"]);
      expect(response.headers.get("Retry-After")).toBe("30");
      const result = await response.json();
      expect(result).toEqual({ code, error: expect.any(String) });
      expect(result.error).not.toContain("private-");
    }
  }
});
