import { expect, spyOn, test } from "bun:test";
import { MessageError } from "@mothership/ui/i18n";
import { ApiError, type RequestApi } from "../api";
import { localOperation, refreshForLocalRetry, unconfirmed, waitForLocalHandoff } from "../local-handoff";

const originId = crypto.randomUUID(), operationId = crypto.randomUUID();
const loginRef = crypto.randomUUID().replaceAll("-", "");
const url = `http://l-${originId}.${loginRef}.localhost:49152/_handoff#ticket`;
const path = "/api/organizations/example/workbenches/device";

test("only a handoff for the original local browser host can resume the session", () => {
  expect(localOperation({ url, operationId }, originId)).toBe(operationId);
  expect(() => localOperation({ url, operationId }, crypto.randomUUID())).toThrow();
  expect(() => localOperation({ url })).toThrow();
  expect(() => localOperation({ url, operationId: "../connect" })).toThrow();
  for (const invalid of [url.replace(".localhost", ".example.com"), url.replace("49152", ""), url.replace("#ticket", ""),
    url.replace("." + loginRef, ""), url.replace(loginRef, "bad"), url.replace("#ticket", "?token=bad#ticket"),
    url.replace("/_handoff", "/"), url.replace("l-", "user@l-"), url.replace("http:", "https:")]) {
    expect(() => localOperation({ url: invalid, operationId })).toThrow();
  }
});

test.each([401, 403, 409])("an explicit %i ends polling without presenting a machine error", async status => {
  const failure = new ApiError(status, "请重新确认设备");
  const api = (async () => { throw failure; }) as unknown as RequestApi;
  await expect(waitForLocalHandoff(api, path, operationId, new AbortController().signal)).rejects.toBe(failure);
});

test("leaving the card stops polling without cancelling under a different identity", async () => {
  const controller = new AbortController();
  const calls: string[] = [];
  const api = (async (_: string, method: string) => {
    calls.push(method);
    controller.abort();
    return { status: "pending" };
  }) as unknown as RequestApi;
  await expect(waitForLocalHandoff(api, path, operationId, controller.signal)).rejects.toThrow();
  expect(calls).toEqual(["GET"]);
});

test("a stalled catalog refresh after cancellation releases the card without blaming the computer", async () => {
  const deadline = new AbortController();
  const timeout = spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
  try {
    const stalled = refreshForLocalRetry(() => new Promise(() => {}));
    deadline.abort();
    expect(await stalled).toBe(false);
  } finally { timeout.mockRestore(); }
  expect(await refreshForLocalRetry(async () => ({}))).toBe(true);
  expect(await refreshForLocalRetry(async () => { throw new Error("offline"); })).toBe(false);
});

test("a stalled poll cannot override confirmation, and an unavailable platform is distinct from cancellation", async () => {
  const run = async (online: boolean) => {
    const api = (async (url: string, method: string, _: unknown, signal: AbortSignal) => {
      expect(url).toBe(path + "/local-handoffs/" + operationId);
      if (method === "GET") return new Promise((_, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
      expect(method).toBe("DELETE");
      if (!online) throw new TypeError("Network error");
      return { status: "confirmed" };
    }) as unknown as RequestApi;
    return waitForLocalHandoff(api, path, operationId, new AbortController().signal);
  };
  const deadline = new AbortController();
  const timeout = spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
  const results = Promise.allSettled([run(true), run(false)]);
  timeout.mockRestore();
  deadline.abort();
  expect(await results).toEqual([{ status: "fulfilled", value: "confirmed" }, { status: "rejected", reason: new MessageError(unconfirmed) }]);
});
