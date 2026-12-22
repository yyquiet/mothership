import { expect, test } from "bun:test";
import { createAppWithDatabase } from "../app";
import { sandboxBinding } from "../db/schema";
import { fixture, input } from "./managed-fixture";

test("managed power routes are service-only and preserve reservations", async () => {
  const calls: string[] = [];
  let respond = () => Response.json({ id: "native", state: "running", changed: false });
  const f = fixture(async (url, init) => {
    if (String(url).endsWith("/sandboxes")) return Response.json({ id: "native" });
    expect(new Headers(init?.headers).get("x-cluster-attempt")).toBeTruthy();
    calls.push(String(url));
    return respond();
  });
  const allocation = await f.lifecycle.create("p", input("r"));
  const app = createAppWithDatabase(f.config, f.db, f.sqlite, { lifecycle: f.lifecycle });
  const send = (op: string, headers: Record<string, string> = {}) =>
    app.handle(
      new Request("http://cluster/api/v2/sandboxes/r/" + op, {
        method: "POST",
        headers: { Authorization: "Bearer test-key", ...headers },
      }),
    );
  expect((await send("start", { Authorization: "" })).status).toBe(401);
  expect((await send("restart", { "Sec-Fetch-Site": "same-origin" })).status).toBe(403);
  expect(calls).toHaveLength(0);
  expect(await (await send("start")).json()).toEqual({
    sandbox_id: "r",
    provider_sandbox_id: "native",
    changed: false,
    state: "running",
  });
  respond = () => Response.json({ id: "native", state: "running", changed: true });
  expect((await send("restart")).status).toBe(200);
  expect(calls).toEqual(["http://node/v1/sandboxes/native/start", "http://node/v1/sandboxes/native/restart"]);
  respond = () => Response.json({ id: "different", state: "running", changed: true });
  expect((await send("start")).status).toBe(502);
  respond = () => new Response("sensitive", { status: 404 });
  const old = await send("start");
  expect(old.status).toBe(502);
  expect(await old.text()).not.toContain("sensitive");
  expect(f.lifecycle.find("r")).toEqual(allocation);
  f.db
    .update(sandboxBinding)
    .set({ expiresAt: Date.now() - 100 })
    .run();
  expect((await send("restart")).status).toBe(410);
  expect(calls).toHaveLength(4);
});

test("release wins a race with a pending start", async () => {
  const pending = Promise.withResolvers<Response>();
  const { lifecycle } = fixture(async (url) =>
    String(url).endsWith("/start") ? pending.promise : Response.json({ id: "native" }),
  );
  await lifecycle.create("p", input("busy"));
  const first = lifecycle.power("busy", "start");
  await expect(lifecycle.power("busy", "restart")).rejects.toMatchObject({ status: 409 });
  await lifecycle.release("busy");
  pending.resolve(Response.json({ id: "native", state: "running", changed: true }));
  await expect(first).rejects.toMatchObject({ status: 409 });
  expect(lifecycle.find("busy")?.state).toBe("releasing");
});

test.each([
  "start",
  "restart",
] as const)("%s rejects disabled nodes but keeps draining allocations usable", async (action) => {
  let calls = 0;
  const f = fixture(async (url) => {
    if (String(url).endsWith("/sandboxes")) return Response.json({ id: "original" });
    calls++;
    return Response.json({ id: "original", state: "running", changed: true });
  });
  await f.lifecycle.create("p", input("existing"));
  const app = createAppWithDatabase(f.config, f.db, f.sqlite, { lifecycle: f.lifecycle });
  const send = () =>
    app.handle(
      new Request(`http://cluster/api/v2/sandboxes/existing/${action}`, {
        method: "POST",
        headers: { Authorization: "Bearer test-key" },
      }),
    );
  f.servers.update("n", { status: "disabled" });
  const blocked = await send();
  expect(blocked.status).toBe(503);
  expect(await blocked.json()).toMatchObject({ error: { code: "SERVER_DISCONNECTED" } });
  expect(calls).toBe(0);
  f.servers.update("n", { status: "draining" });
  expect((await send()).status).toBe(200);
  expect(calls).toBe(1);
});
