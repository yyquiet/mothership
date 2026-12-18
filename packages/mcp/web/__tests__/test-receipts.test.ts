import { expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import type { BrowserApi } from "@mothership/ui";
import { failureMessage, selectLanguage } from "@mothership/ui/i18n";
import { readReport, submitTest, type TestReport } from "../test-receipts";

const key = ["service", "candidate", 4], path = "/test", signal = new AbortController().signal;
const attempt = (id: string, time: number) => ({
  attemptId: id, revision: 4, updatedAt: new Date(time).toISOString(), state: "failed", stages: {
    connection: "passed", initialize: "passed", discovery: "failed",
  }, message: "safe message", code: "MCP_TEST_SIZE_LIMIT", details: { params: { maxBytes: 1048576 } },
} as const);

test("only the same attempt in this account retains the validated POST receipt across polling and language changes", async () => {
  const client = new QueryClient();
  let report = attempt("one", 1), posts = 0;
  const api = Object.assign(async () => report, { receipt: async () => { posts++; return { data: report, requestId: "submit" }; } }) as unknown as BrowserApi;
  await submitTest(client, key, api, path, 4);
  const original = await readReport(client, key, api, path, signal);
  expect(original?.requestId).toBe("submit");
  try {
    selectLanguage("en-US");
    expect(failureMessage(report)).toBe("The MCP tool list exceeds 1 MiB.");
    selectLanguage("zh-CN");
    expect(failureMessage(report)).toBe("MCP 工具列表大小超过 1 MiB。");
    expect(posts).toBe(1);
  } finally { selectLanguage("zh-CN"); }
  expect((await readReport(new QueryClient(), key, api, path, signal))?.requestId).toBeUndefined();
  report = attempt("two", 2);
  expect((await readReport(client, key, api, path, signal))?.requestId).toBeUndefined();
});

test("a late diagnostic POST cannot displace the newer attempt already seen by a poll", async () => {
  const client = new QueryClient();
  const pending = Promise.withResolvers<{ data: TestReport; requestId: string }>();
  const api = { receipt: () => pending.promise } as unknown as BrowserApi;
  const submit = submitTest(client, key, api, path);
  client.setQueryData(key, attempt("latest", 2));
  pending.resolve({ data: attempt("earlier", 1), requestId: "late" });
  await submit;
  expect(client.getQueryData(key)).toEqual(attempt("latest", 2));
});
