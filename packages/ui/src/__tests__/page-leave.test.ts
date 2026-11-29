import { expect, test } from "bun:test";
import { createPageLeaveRegistry } from "../page-leave";

test("a clean page does not prompt when leaving", async () => {
  const registry = createPageLeaveRegistry();
  registry.register("details", { dirty: false, pending: false });
  expect(await registry.request(async () => { throw new Error("unexpected prompt"); })).toBe(true);
});

test("declining discard keeps the current page guarded", async () => {
  const registry = createPageLeaveRegistry();
  registry.register("form", { dirty: true, pending: false });
  expect(await registry.request(async () => false)).toBe(false);
  expect(registry.status()).toEqual({ dirty: true, pending: false });
  expect(await registry.request(async () => true)).toBe(true);
});

test("a submitting drawer blocks leaving even when its inputs are clean", async () => {
  const registry = createPageLeaveRegistry();
  registry.register("saving", { dirty: false, pending: true });
  expect(await registry.request(async () => { throw new Error("submission cannot be discarded"); })).toBe(false);
});

test("repeated navigation while a discard prompt is open cannot both proceed", async () => {
  const registry = createPageLeaveRegistry();
  registry.register("form", { dirty: true, pending: false });
  let answer!: (value: boolean) => void;
  const first = registry.request(() => new Promise<boolean>(resolve => { answer = resolve; }));
  expect(await registry.request(async () => true)).toBe(false);
  answer(true);
  expect(await first).toBe(true);
});

test("closing an old drawer releases its stale navigation guard", async () => {
  const registry = createPageLeaveRegistry();
  registry.register("old", { dirty: true, pending: true });
  registry.unregister("old");
  expect(registry.status()).toEqual({ dirty: false, pending: false });
  expect(await registry.request(async () => false)).toBe(true);
});

test("the current states of all mounted drawers determine whether leaving is safe", async () => {
  const registry = createPageLeaveRegistry();
  registry.register("first", { dirty: false, pending: false });
  registry.register("second", { dirty: true, pending: false });
  expect(await registry.request(async () => false)).toBe(false);
  registry.register("second", { dirty: false, pending: false });
  expect(await registry.request(async () => { throw new Error("saved drawers are clean"); })).toBe(true);
});

test("a submission starting while confirmation is open still blocks the transition", async () => {
  const registry = createPageLeaveRegistry();
  registry.register("form", { dirty: true, pending: false });
  expect(await registry.request(async () => {
    registry.register("form", { dirty: true, pending: true });
    return true;
  })).toBe(false);
});

test("a failed confirmation does not permanently lock future navigation", async () => {
  const registry = createPageLeaveRegistry();
  registry.register("form", { dirty: true, pending: false });
  await expect(registry.request(async () => { throw new Error("dialog unavailable"); })).rejects.toThrow("dialog unavailable");
  expect(await registry.request(async () => true)).toBe(true);
});

test("an existing drawer-close confirmation excludes a second navigation confirmation", async () => {
  const registry = createPageLeaveRegistry();
  registry.register("form", { dirty: true, pending: false, confirming: true });
  expect(await registry.request(async () => { throw new Error("second confirmation must not open"); })).toBe(false);
  registry.register("form", { dirty: true, pending: false, confirming: false });
  expect(await registry.request(async () => false)).toBe(false);
});
