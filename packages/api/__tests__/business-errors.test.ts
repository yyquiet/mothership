import { expect, test } from "bun:test";
import { ApiError, ApiProtocolError, readApiData, readApiReceipt } from "../client";
import { checkErrorCodes, projectErrorParams } from "../contracts";
import { apiResult, wrapApiResponse } from "../server";

test("服务诊断只保留受影响的扩展键或完整依赖链", () => {
  const services = "report → notify → report";
  expect(projectErrorParams("EXTENSION_SERVICE_CYCLE", { services, token: "secret" })).toEqual({ services });
  expect(projectErrorParams("EXTENSION_SERVICE_REQUIRED", { services: "notify, report" })).toEqual({ services: "notify, report" });
  expect(projectErrorParams("EXTENSION_SERVICE_REQUIRED", { services: "notify → report" })).toBeUndefined();
  expect(projectErrorParams("EXTENSION_SERVICE_CYCLE", { services: "report → https://private" })).toBeUndefined();
  const project = (input: object) => projectErrorParams("EXTENSION_SERVICE_REQUIRED", input);
  const diagnosis = { reason: "AMBIGUOUS", contract: "notifications.send", declared: "^1", services: "alpha, beta" };
  expect(project({ ...diagnosis, token: "hidden", method: "unrelated", lng: "en" })).toEqual(diagnosis);
  const version = { ...diagnosis, reason: "VERSION", current: "2.0.0", services: "alpha", declared: ">=1.0.0\t  <2.0.0" };
  expect(project(version)).toEqual({ ...version, declared: ">=1.0.0 <2.0.0" });
  expect(project({ ...version, declared: "\n\t" })).toBeUndefined();
  for (const invalid of [{ services: "alpha, https://private" }, { contract: "token=secret" }, { reason: "UNKNOWN" },
    { declared: "{{secret}}" }, { reason: "INPUT", current: "1.0.0", method: "secret/key" }, { reason: "OUTPUT" }])
    expect(project({ ...diagnosis, ...invalid })).toBeUndefined();
});

test("a domain projection keeps only the declared tuple and the HTTP trace", async () => {
  const request = new Request("http://localhost/api/skills/inspect", { method: "POST" });
  const result = await wrapApiResponse(request, Response.json({
    code: "skill-batch-limit", error: "Public description", location: "manifest",
    params: { limit: 50, apiKey: "SECRET", maxBytes: 400, lng: "fr", defaultValue: "SECRET" },
    details: { stack: "SECRET" }, token: "SECRET",
  }, { status: 413 }));
  const requestId = result.headers.get("X-Request-Id");
  expect(requestId).toBeTruthy();
  await expect(readApiData(result)).rejects.toMatchObject({
    status: 413, code: "SKILL_BATCH_LIMIT", details: { location: "manifest", params: { limit: 50 } }, requestId,
  });
  const failure = apiResult("POST", "/api/skills/inspect", {
    code: "SKILL_BATCH_LIMIT", params: { limit: 50, password: "SECRET" }, error: "SECRET",
  }, 500);
  expect(JSON.stringify(failure)).not.toContain("SECRET");
  expect(failure.body).toMatchObject({ error: { code: "INTERNAL_ERROR" } });
});

test("projection drops unexpected keys, inherited values, invalid limits and unlisted subtypes", () => {
  const code = "SKILL_BATCH_LIMIT";
  for (const input of [null, {}, [], Object.create({ limit: 50 }), ...[-1, 0, 2.5, "30", NaN, Infinity,
    Number.MAX_SAFE_INTEGER + 1, { token: "SECRET" }, [1]].map(limit => ({ limit }))]) {
    expect(projectErrorParams(code, input)).toBeUndefined();
  }
  expect(projectErrorParams(code, JSON.parse('{"limit":30,"__proto__":{"x":1},"lng":"SECRET","count":5}'))).toEqual({ limit: 30 });
  for (const reason of ["NODE_SLOTS", "NODE_RESOURCES"]) {
    expect(projectErrorParams("NO_ELIGIBLE_NODE", { reason, token: "SECRET" })).toEqual({ reason });
  }
  expect(projectErrorParams("NO_ELIGIBLE_NODE", { reason: "IMAGE_PULL" })).toBeUndefined();
  expect(projectErrorParams("UPSTREAM_MISSING", { reason: "SECRET" })).toBeUndefined();
  expect(projectErrorParams("UPSTREAM_MISSING", { reason: "LIBRARY", token: "SECRET" })).toEqual({ reason: "LIBRARY" });
  expect(projectErrorParams("MODEL_TEST_AUTH_FAILED", { upstreamStatus: 429 })).toBeUndefined();
  expect(projectErrorParams("MCP_TEST_RATE_LIMITED", { upstreamStatus: 401 })).toBeUndefined();
  expect(projectErrorParams("MODEL_TEST_REJECTED", { upstreamStatus: 422 })).toEqual({ upstreamStatus: 422 });
  expect(projectErrorParams("FUTURE_CODE", { limit: 50 })).toBeUndefined();
});

test("server, inventory and client agree on wire code separators", async () => {
  for (const code of ["A__B", "CODE_", "_CODE", "1START"]) {
    expect(() => checkErrorCodes({ domain: [code] })).toThrow();
    const { body } = apiResult("POST", "/api/skills/inspect", { code, error: "Invalid" }, 422);
    expect(body).toMatchObject({ error: { code: "VALIDATION_FAILED" } });
    await expect(readApiData(Response.json(body, { status: 422 }))).rejects.toBeInstanceOf(ApiError);
    await expect(readApiData(Response.json({ error: { code, message: "Invalid" }, requestId: "id" },
      { status: 422 }))).rejects.toBeInstanceOf(ApiProtocolError);
  }
});

test("non-paged receipts do not replace operation IDs or accept mismatched traces", async () => {
  const result = { data: { requestId: "business", results: [{ status: "failed" }] }, requestId: "transport" };
  expect(await readApiReceipt(Response.json(result))).toEqual(result);
  await expect(readApiReceipt(Response.json(result, { headers: { "X-Request-Id": "another" } }))).rejects.toBeInstanceOf(ApiProtocolError);
  await expect(readApiReceipt(Response.json({ ...result, pagination: {} }))).rejects.toBeInstanceOf(ApiProtocolError);
});

test("extension locations are scoped, bounded and projected only under details.params", () => {
  const code = "EXTENSION_CONTRACT_INVALID";
  const project = (location: string) => apiResult("POST", "/api/console-extensions/packages", {
    code, error: "Invalid contract", location: "private/raw", params: { location, secret: "private" },
  }, 422).body;
  const deepest = "output" + ("." + "a".repeat(64)).repeat(16);
  expect(projectErrorParams(code, { location: "input" + ".x".repeat(17) })).toBeUndefined();
  expect(projectErrorParams(code, { location: deepest + ".x" })).toBeUndefined();
  for (const location of ["input.items.3.name", "output.answer", "contracts.json", deepest]) {
    const body = project(location);
    expect(body).toMatchObject({ error: { details: { params: { location } } } });
    expect((body as { error: { details?: { location?: unknown } } }).error.details?.location).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain("private");
  }
  expect(projectErrorParams(code, { location: "capabilities.models" })).toEqual({ location: "capabilities.models" });
  expect(projectErrorParams(code, { location: "capabilities.models.private" })).toEqual({ location: "capabilities" });
  expect(projectErrorParams(code, { location: "manifest.json.config.private" })).toEqual({ location: "manifest.json" });
  expect(projectErrorParams(code, { location: "theme" })).toEqual({ location: "theme" });
  expect(projectErrorParams(code, { location: "theme.assets.scene" })).toEqual({ location: "theme" });
  expect(projectErrorParams(code, { location: "contributes.theme" })).toEqual({ location: "contributes" });
  for (const path of ["input.a/private", "output." + "a".repeat(65), "input..private", "private", "config.user/private"])
    expect(JSON.stringify(project(path))).not.toContain("private");
  expect(projectErrorParams("EXTENSION_CONFIG_INVALID", { location: "output.name" })).toBeUndefined();
  expect(projectErrorParams("EXTENSION_CONFIG_INVALID", { location: "config.region" })).toEqual({ location: "config.region" });
  expect(projectErrorParams("EXTENSION_CONFIG_INVALID", Object.create({ location: "config.region" }))).toBeUndefined();
});
