import { expect, test } from "bun:test";
import { z } from "zod";
import { api, body, json } from "../http";

test.each([
  ["application/json", "{", 400],
  ["application/json", '{"key":"1","key":"2"}', 400],
  ["application/json", "{}", 422],
  ["application/json", "x".repeat(16385), 413],
  ["text/plain", "{}", 415],
])("device input uses %s and rejects invalid requests", async (type, input, status) => {
  const request = new Request("http://localhost", { method: "POST", headers: { "Content-Type": type }, body: input });
  const result = await api(async () => json(await body(request, z.object({ key: z.string() }))));
  expect(result.status).toBe(status);
});
