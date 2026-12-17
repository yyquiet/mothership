import { workbenchReply } from "./workbench-reply.mjs";
import { expect, test } from "bun:test";
import { createMarketState } from "../image/plugins/state.mjs";
import { createMarketApi } from "../image/plugins/api.mjs";
const rid = "10000000-0000-4000-8000-000000000001";
const vid = "20000000-0000-4000-8000-000000000001";
const row = {
  resourceId: rid,
  versionId: vid,
  name: "周报",
  packageName: "weekly",
  packageVersion: "1.0.0",
  current: true,
  notes: "说明",
  publishedAt: "2026-01-01T00:00:00Z",
  withdrawnAt: null,
  definition: {
    bundledDependencies: [],
    sha256: "a".repeat(64),
    packageName: "weekly",
    packageVersion: "1.0.0",
    dshRange: "0.2.2-rc.5",
    description: "整理周报",
  },
};

function fixture() {
  const requests = [];
  let clock = 10;
  const state = createMarketState({ now: () => clock });
  const load = (channel) =>
    state.read(channel, (signal) => new Promise((resolve, reject) => requests.push({ signal, resolve, reject })));
  return {
    state,
    requests,
    load,
    elapse: (ms) => {
      clock += ms;
    },
  };
}
test("late tab reads cannot replace a newer response or reopen a closed detail", async () => {
  const { state, requests, load } = fixture();
  const a = load("list"),
    b = load("list");
  requests[1].resolve(["new"]);
  await b;
  requests[0].resolve(["old"]);
  await a;
  expect(state.getSnapshot().list.data).toEqual(["new"]);
  const pending = load("detail");
  state.clear("detail");
  requests[2].resolve(row);
  await pending;
  expect(state.getSnapshot().detail).toBeUndefined();
});
test("disconnect and identity denial clear every channel and invalidate concurrent reads", async () => {
  const { state, requests, load } = fixture();
  const pending = load("detail");
  const list = load("list");
  requests[1].reject({ status: 401 });
  await list;
  requests[0].resolve(row);
  await pending;
  expect(state.getSnapshot()).toEqual({ denied: true });
  state.reset();
  const next = load("list");
  state.reset();
  requests[2].resolve([row]);
  await next;
  expect(state.getSnapshot()).toEqual({});
});
test("a response after the read deadline or an unavailable exact version yields no stale detail", async () => {
  const { state, requests, load, elapse } = fixture();
  const slow = load("detail");
  elapse(60_000);
  requests[0].resolve(row);
  await slow;
  expect(state.getSnapshot().detail).toMatchObject({ status: "error" });
  const refresh = load("detail");
  requests[1].reject({ status: 404 });
  await refresh;
  expect(state.getSnapshot().detail).toEqual({ status: "unavailable" });
});
test("the browser pins account, member and workspace binding before accepting exact versions or writes", async () => {
  const calls = [];
  let binding = "account-a-workspace-1",
    data = [row];
  const api = createMarketApi(async (path, options) => {
    calls.push({ path, options });
    return workbenchReply(data, { headers: { "x-mothership-plugin-binding": binding } });
  });
  expect(await api.catalog()).toEqual([row]);
  data = { ...row, versionId: crypto.randomUUID() };
  await expect(api.version(rid, vid)).rejects.toMatchObject({ invalid: true });
  data = { ...row, definition: { ...row.definition, sha256: "invalid" } };
  await expect(api.version(rid, vid)).rejects.toMatchObject({ invalid: true });
  expect(calls[1].path).toBe("/api/v1/workbench/plugins/catalog/" + rid + "/versions/" + vid);
  expect(new Headers(calls[1].options.headers).get("x-mothership-plugin-binding")).toBe(binding);
  expect(calls[1].options.credentials).toBe("same-origin");
  expect(calls[1].options.cache).toBe("no-store");
  binding = "account-b-workspace-1";
  data = [];
  await expect(api.catalog()).rejects.toMatchObject({ status: 401 });
});
test("backend errors and malformed rows never become an empty successful list", async () => {
  await expect(createMarketApi(async () => new Response(null, { status: 503 })).catalog()).rejects.toMatchObject({
    status: 503,
  });
  await expect(
    createMarketApi(async () => workbenchReply([{}], { headers: { "x-mothership-plugin-binding": "scope" } })).catalog(),
  ).rejects.toMatchObject({ invalid: true });
  const headers = { "x-mothership-plugin-binding": "scope", "X-Request-Id": "request-a" };
  for (const value of [[], { data: [], requestId: "request-b" }, { data: [], requestId: "request-a", error: {} }]) {
    const api = createMarketApi(async () => Response.json(value, { headers }));
    await expect(api.catalog()).rejects.toMatchObject({ invalid: true });
    expect(() => api.currentBinding()).toThrow();
  }
});
test("an open detail keeps its controls mounted during a periodic observation and clears them on identity loss", async () => {
  const state = createMarketState();
  await state.read("list", async () => ({ observed: "running" }));
  let deny;
  const refreshing = state.read(
    "list",
    () =>
      new Promise((_, reject) => {
        deny = reject;
      }),
    true,
  );
  const during = state.getSnapshot();
  deny({ status: 403 });
  await refreshing;
  expect(during.list).toEqual({ status: "ready", data: { observed: "running" } });
  expect(state.getSnapshot()).toEqual({ denied: true });
});

test("a confirmed managed detail retries transient background failures without retaining private data", async () => {
  const state = createMarketState();
  await state.read("list", async () => ({ observed: "running" }));
  for (let attempt = 0; attempt < 2; attempt++) {
    await state.read("list", async () => { throw {status:503, message:"PRIVATE", requestId:"PRIVATE", code:"PRIVATE", wireCode:"PRIVATE"}; }, true);
    expect(state.getSnapshot().list).toEqual({status:"error", failure: { status: 503 }, retryBackground:true});
  }
  await state.read("list", async () => null, true);
  expect(state.getSnapshot().list).toEqual({status:"ready",data:null});
  await state.read("list", async () => { throw {status:403}; }, true);
  expect(state.getSnapshot()).toEqual({denied:true});
});
