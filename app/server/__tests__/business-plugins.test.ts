import { expect, test } from "bun:test";
import { businessHost } from "../business-host";

test("Cordis requires published dependencies, rolls back partial startup, and disposes once", async () => {
  const host = businessHost();
  const events: string[] = [];
  await host.install(
    "a",
    [],
    () => 1,
    (_, life) =>
      life.close(() => {
        events.push("close");
      }),
  );
  await expect(host.install("a", [], () => 2)).rejects.toThrow("a");
  await expect(host.install("b", ["missing"], () => 3)).rejects.toThrow("missing");
  await expect(
    host.install("c", ["a"], () => {
      throw Error("boom");
    }),
  ).rejects.toThrow("boom");
  await host.close();
  await host.close();
  expect(events).toEqual(["close"]);
});

test("workers start after assembly, never overlap and drain before disposal", async () => {
  const host = businessHost();
  let runs = 0,
    drained = false;
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  await host.install(
    "one",
    [],
    () => 1,
    (_, life) => {
      life.every(5, async () => {
        runs++;
        await pending;
        drained = true;
      });
    },
  );
  await Bun.sleep(10);
  expect(runs).toBe(0);
  host.start();
  await Bun.sleep(30);
  const stop = host.close();
  expect(runs).toBe(1);
  finish();
  await stop;
  expect(drained).toBe(true);
});
