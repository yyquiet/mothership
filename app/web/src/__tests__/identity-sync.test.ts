import { expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import { createIdentitySynchronizer } from "../identity-sync";

test("a notification during manual refresh cancels its stale identity and commits the newest read", async () => {
  const client = new QueryClient();
  const pending: { signal: AbortSignal; resolve: (value: { userId: string }) => void }[] = [];
  const sync = createIdentitySynchronizer(client, signal => new Promise<{ userId: string }>(resolve => pending.push({ signal, resolve })));
  const result = sync.refresh();
  while (pending.length < 1) await Bun.sleep(0);
  sync.changed();
  while (pending.length < 2) await Bun.sleep(0);
  pending[1]!.resolve({ userId: "newest-c" });
  expect(await result).toEqual({ userId: "newest-c" });
  pending[0]!.resolve({ userId: "stale-b" });
  await Bun.sleep(0);
  expect(client.getQueryData(["me"])).toEqual({ userId: "newest-c" });
  expect(pending[0]!.signal.aborted).toBe(true);
  client.clear();
});

test("manual and background identity reads share cancellation instead of overwriting one another", async () => {
  const client = new QueryClient();
  const pending: ((value: { userId: string }) => void)[] = [];
  const sync = createIdentitySynchronizer(client, () => new Promise<{ userId: string }>(resolve => pending.push(resolve)));
  const old = client.fetchQuery(sync.query).catch(() => null);
  while (pending.length < 1) await Bun.sleep(0);
  const newest = sync.refresh();
  while (pending.length < 2) await Bun.sleep(0);
  pending[1]!({ userId: "current" }); expect(await newest).toEqual({ userId: "current" });
  pending[0]!({ userId: "old" }); await old; await Bun.sleep(0);
  expect(client.getQueryData(["me"])).toEqual({ userId: "current" });
  client.clear();
});
