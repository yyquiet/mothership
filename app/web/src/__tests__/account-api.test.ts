import { afterAll, expect, test } from "bun:test";
import { forAccount, request, ApiError } from "../api";

const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(input) {
  if (new URL(input.url).pathname === "/denied") return Response.json({ error: "Account changed" }, { status: 409 });
  return Response.json({ account: input.headers.get("X-Mothership-Account"), method: input.method,
    body: input.method === "POST" ? await input.json() : null });
} });
afterAll(() => server.stop(true));

test("requests remain bound to their account after another account creates its own API", async () => {
  const a = forAccount("account-a"), b = forAccount("account-b");
  expect(await a(server.url.href, "POST", { name: "draft-a" })).toEqual({ account: "account-a", method: "POST", body: { name: "draft-a" } });
  expect(await b(server.url.href)).toEqual({ account: "account-b", method: "GET", body: null });
  expect(await a(server.url.href)).toEqual({ account: "account-a", method: "GET", body: null });
  expect(await request(server.url.href)).toEqual({ account: null, method: "GET", body: null });
});
test("account mismatches retain their status so the authentication boundary can synchronize", async () => {
  const error = await forAccount("old-account")(new URL("denied", server.url).href).catch(error => error);
  expect(error).toBeInstanceOf(ApiError); if (error instanceof ApiError) expect(error.status).toBe(409);
});
