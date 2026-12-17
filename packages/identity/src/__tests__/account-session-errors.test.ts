import { expect, test } from "bun:test";
import { createAccountSessionService } from "../services/account-sessions";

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
