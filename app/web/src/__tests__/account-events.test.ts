import { expect, test } from "bun:test";
import { publishAccountChange, subscribeAccountChanges } from "../account-events";

test("cross-tab events contain only a change signal and listeners can unsubscribe", async () => {
  const external = new BroadcastChannel("mothership-account");
  let notify!: () => void;
  const observed = new Promise<void>(resolve => { notify = resolve; });
  let count = 0;
  const dispose = subscribeAccountChanges(() => { count++; notify(); });
  external.postMessage({ type: "unrelated" });
  external.postMessage({ type: "account-changed" });
  await Promise.race([observed, Bun.sleep(1000).then(() => { throw new Error("Missing account change"); })]);
  expect(count).toBe(1);
  const payload = new Promise(resolve => external.addEventListener("message", e => resolve(e.data), { once: true }));
  publishAccountChange();
  expect(await payload).toEqual({ type: "account-changed" });
  dispose(); external.close();
});
