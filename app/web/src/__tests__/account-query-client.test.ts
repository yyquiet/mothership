import { useResourceSnapshot } from "@mothership/ui";
import { expect, test } from "bun:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ApiError } from "../api";
import { createAccountQueryClient } from "../account-query-client";

test("an account mismatch refreshes identity without discarding the unsaved view's authentication snapshot", async () => {
  const authentication = new QueryClient();
  authentication.setQueryData(["me"], { userId: "previous" });
  const account = createAccountQueryClient(authentication);
  await expect(account.fetchQuery({ queryKey: ["members"], queryFn: async () => { throw new ApiError(409, "changed", "ACCOUNT_CHANGED"); } })).rejects.toThrow("changed");
  expect(authentication.getQueryData(["me"])).toEqual({ userId: "previous" });
  expect(authentication.getQueryState(["me"])?.isInvalidated).toBe(true);
  account.clear(); authentication.clear();
});

test("an expired business query clears stale authentication in the outer cache", async () => {
  const authentication = new QueryClient();
  authentication.setQueryData(["me"], { userId: "previous" });
  const account = createAccountQueryClient(authentication);
  await expect(account.fetchQuery({ queryKey: ["members", "organization"], queryFn: async () => { throw new ApiError(401, "expired"); } })).rejects.toThrow("expired");
  expect(authentication.getQueryData(["me"])).toBeUndefined();
  account.clear(); authentication.clear();
});

test("an expired mutation also invalidates the stale authentication boundary", async () => {
  const authentication = new QueryClient();
  authentication.setQueryData(["me"], { userId: "previous" });
  const account = createAccountQueryClient(authentication);
  const mutation = account.getMutationCache().build(account, { mutationFn: async () => { throw new ApiError(401, "expired"); } });
  await expect(mutation.execute(undefined)).rejects.toThrow("expired");
  expect(authentication.getQueryData(["me"])).toBeUndefined();
  account.clear(); authentication.clear();
});

test("an organization-specific refusal does not sign out a valid account", async () => {
  const authentication = new QueryClient();
  authentication.setQueryData(["me"], { userId: "current" });
  const account = createAccountQueryClient(authentication);
  account.setQueryData(["organizations"], []);
  await expect(account.fetchQuery({ queryKey: ["members", "other"], queryFn: async () => { throw new ApiError(403, "forbidden"); } })).rejects.toThrow("forbidden");
  expect(authentication.getQueryData(["me"])).toEqual({ userId: "current" });
  expect(authentication.getQueryState(["me"])?.isInvalidated).toBe(true);
  expect(account.getQueryState(["organizations"])?.isInvalidated).toBe(true);
  account.clear(); authentication.clear();
});

type Rows = { id: string }[];

// Each render starts with a new component, without any local denial history.
function snapshot(client: QueryClient, queryKey: string[], result: { data: Rows | undefined; error: Error | null } = client.getQueryState<Rows>(queryKey)!) {
  let value!: ReturnType<typeof useResourceSnapshot<Rows>>;
  function Probe() {
    value = useResourceSnapshot(result, client, queryKey);
    return null;
  }
  renderToStaticMarkup(createElement(Probe));
  return value;
}

test("a list stays hidden after denial through later transient failures, until a fresh successful read", async () => {
  const authentication = new QueryClient();
  const client = createAccountQueryClient(authentication);
  const queryKey = ["users"];
  const data = [{ id: "visible" }];
  const read = async (status?: number) => {
    await client.fetchQuery({ queryKey, queryFn: async () => {
      if (status) throw new ApiError(status, "unavailable");
      return data;
    } }).catch(() => {});
    return snapshot(client, queryKey).data;
  };
  for (const status of [401, 403]) {
    expect(await read()).toEqual(data);
    expect(await read(503)).toEqual(data);
    expect(await read(status)).toBeUndefined();
    expect(await read(503)).toBeUndefined();
    expect(await read()).toEqual(data);
    expect(await read(503)).toEqual(data);
  }
  client.clear();
  authentication.clear();
});

test("a late MCP save cannot restore a denied list, even if a manual cache write clears its error", async () => {
  const authentication = new QueryClient();
  const client = createAccountQueryClient(authentication);
  const queryKey = ["/api/mcp"];
  const data = [{ id: "private" }];
  const denied = new ApiError(403, "forbidden");
  const pending = Promise.withResolvers<{ id: string }>();
  await client.fetchQuery({ queryKey, queryFn: async () => data });
  const { canMerge } = snapshot(client, queryKey);
  const save = pending.promise.then(row => {
    if (canMerge()) client.setQueryData<Rows>(queryKey, prior => [...(prior ?? []), row]);
    return client.invalidateQueries({ queryKey });
  });
  await expect(client.fetchQuery({ queryKey, queryFn: async () => { throw denied; } })).rejects.toBe(denied);
  pending.resolve({ id: "saved" });
  await save;
  expect(client.getQueryState(queryKey)?.error).toBe(denied);
  expect(client.getQueryData(queryKey)).toEqual(data);
  client.setQueryData<Rows>(queryKey, prior => [...prior!, { id: "manual" }]);
  expect(client.getQueryState(queryKey)?.error).toBeNull();
  expect(snapshot(client, queryKey)).toMatchObject({ data: undefined, error: denied });
  expect(canMerge()).toBe(false);

  const stale = Promise.withResolvers<Rows>();
  const reading = client.fetchQuery({ queryKey, queryFn: () => stale.promise });
  expect(snapshot(client, queryKey).data).toBeUndefined();
  await client.cancelQueries({ queryKey });
  stale.resolve(data);
  await reading;
  await client.fetchQuery({ queryKey: [...queryKey, "runtime-summary"], queryFn: async () => data });
  expect(snapshot(client, queryKey).data).toBeUndefined();
  await client.fetchQuery({ queryKey, queryFn: async () => [{ id: "permitted" }] });
  expect(snapshot(client, queryKey).data).toEqual([{ id: "permitted" }]);
  client.clear(); authentication.clear();
});

test("synchronous observers hide denials before cache notification and recover on an equal GET", async () => {
  const authentication = new QueryClient();
  const client = createAccountQueryClient(authentication);
  const queryKey = ["/api/skills"];
  const data = [{ id: "skill" }];
  client.setQueryData(queryKey, data);
  const observer = new QueryObserver<Rows>(client, { queryKey, enabled: false });
  const seen: (Rows | undefined)[] = [];
  const stop = observer.subscribe(result => {
    if (result.fetchStatus === "idle") seen.push(snapshot(client, queryKey, result).data);
  });
  const stopCache = client.getQueryCache().subscribe(event => {
    if (event.type === "updated" && event.action.type === "success" && !event.action.manual) {
      seen.push(snapshot(client, queryKey, observer.getCurrentResult()).data);
    }
  });
  for (const status of [403, 503]) {
    const failure = new ApiError(status, "unavailable");
    await expect(client.fetchQuery({ queryKey, queryFn: async () => { throw failure; } })).rejects.toBe(failure);
  }
  client.setQueryData(queryKey, data);
  expect(seen).toEqual([undefined, undefined, undefined]);
  await client.fetchQuery({ queryKey, queryFn: async () => data });
  expect(seen.at(-1)).toBe(data);
  stop(); stopCache(); client.clear(); authentication.clear();
});

test("shared data and errors do not transfer denial between accounts, keys or replacement Queries", async () => {
  const authentication = new QueryClient();
  const first = createAccountQueryClient(authentication);
  const second = createAccountQueryClient(authentication);
  const queryKey = ["sandboxes", "one"], otherKey = ["sandboxes", "two"];
  const data = [{ id: "same" }];
  const unavailable = new ApiError(503, "unavailable");
  first.setQueryData(queryKey, data);
  await expect(first.fetchQuery({ queryKey, queryFn: async () => { throw new ApiError(401, "expired"); } })).rejects.toThrow("expired");
  await expect(first.fetchQuery({ queryKey, queryFn: async () => { throw unavailable; } })).rejects.toBe(unavailable);
  for (const [client, key] of [[second, queryKey], [first, otherKey]] as const) {
    client.setQueryData(key, data);
    await expect(client.fetchQuery({ queryKey: key, queryFn: async () => { throw unavailable; } })).rejects.toBe(unavailable);
    expect(snapshot(client, key).data).toBe(data);
    expect(snapshot(client, key).canMerge()).toBe(true);
  }
  expect(snapshot(first, queryKey).data).toBeUndefined();
  const original = snapshot(second, queryKey);
  second.clear();
  second.setQueryData(queryKey, data);
  expect(original.canMerge()).toBe(false);
  first.removeQueries({ queryKey });
  first.setQueryData(queryKey, data);
  expect(snapshot(first, queryKey).data).toBe(data);
  first.clear(); second.clear(); authentication.clear();
});
