import { afterEach, expect, test } from "bun:test";
import { problemBody, publicParams, reasons } from "../../error-contract";
import { ClusterClient } from "../api/client";
import { ClusterApiError, creationRejected, failure, LocalError, readFailure } from "../api/errors";
import english from "../en-US.json";
import { diagnostic, messages, describe as summary } from "../errors";
import { browserLanguage, setLanguage } from "../i18n";

afterEach(() => setLanguage("zh-CN"));
const id = crypto.randomUUID();
const path = "/api/v1/pools";
const error = (code: string, params: unknown, status = 400, message = "private-marker") =>
  readFailure(
    path,
    Response.json({ error: { code, message, details: { params } } }, { status, headers: { "X-Request-Id": id } }),
  );
test("every registered code and reason has two non-empty templates and only declared variables", () => {
  const pattern = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/;
  const all = [...Object.keys(reasons), ...Object.values(reasons).flat()];
  for (const key of all) {
    expect(key).toMatch(pattern);
    expect(Object.hasOwn(messages, key), key).toBeTrue();
  }
  for (const [key, templates] of Object.entries(messages)) {
    expect(templates).toHaveLength(2);
    expect(templates[0]).toMatch(/[\u4e00-\u9fff]/);
    expect(templates[1]).toMatch(/[a-z]/i);
    expect(templates[1]).not.toMatch(/[\u4e00-\u9fff]/);
    for (const template of templates) {
      const slots = template.match(/{{.*?}}/g) ?? [];
      expect(slots, key).toEqual(
        key === "LEASE_SECONDS" ? ["{{limit}}"] : key === "NODE_STATUS" ? ["{{upstreamStatus}}"] : [],
      );
    }
  }
  for (const [key, text] of Object.entries(english)) {
    expect(text.trim().length).toBeGreaterThan(0);
    expect(text.match(/{{.*?}}/g) ?? [], key).toEqual(key.match(/{{.*?}}/g) ?? []);
  }
});
test("locale selection uses the independent preference, then browser order, then Chinese", () => {
  expect(browserLanguage("zh-CN", ["en-US"])).toBe("zh-CN");
  expect(browserLanguage(null, ["fr", "en-GB", "zh"])).toBe("en-US");
  expect(browserLanguage("en", ["zh-Hans", "en"])).toBe("zh-CN");
  expect(browserLanguage(null, ["fr"])).toBe("zh-CN");
});
test("only declared own fields from an allowed reason reach both projections", async () => {
  const values = JSON.parse(
    '{"reason":"LEASE_LIMIT","limit":7200,"upstreamStatus":401,"__proto__":{},"lng":"fr","defaultValue":"private-marker","extra":{"limit":42}}',
  );
  const permitted = { reason: "LEASE_LIMIT", limit: 7200 } as const;
  expect(problemBody("INVALID_REQUEST", "invalid lease_seconds", values).error.details?.params).toEqual(permitted);
  expect(publicParams("CONFLICT", values)).toBeUndefined();
  expect(publicParams("INVALID_REQUEST", Object.create(values))).toBeUndefined();
  expect(publicParams("toString", values)).toBeUndefined();
  for (const limit of [0, -1, 60.1, "3600", Number.MAX_SAFE_INTEGER + 1, Infinity, null, {}, undefined]) {
    const e = await error("INVALID_REQUEST", { reason: "LEASE_LIMIT", limit });
    expect(e.params).toEqual({ reason: "LEASE_LIMIT" });
    expect(summary(e)).not.toContain("{{");
  }
  const e = await error("INVALID_REQUEST", values);
  expect(e.params).toEqual(permitted);
  expect(summary(e)).toContain("7,200 秒");
  setLanguage("en-US");
  expect(summary(e)).toContain("7,200 seconds");
  expect(diagnostic(e)).toContain(id);
  expect(JSON.stringify(e) + diagnostic(e)).not.toContain("private-marker");
});
test("status and origin take precedence over untrusted code, text and tracing fields", async () => {
  for (const code of ["__proto__", "CONFLICT__", "unknown", "UNKNOWN_CODE", "toString"]) {
    const e = await error(code, { reason: "IMAGE_PULL" }, 409);
    expect(e.params).toBeUndefined();
    expect(summary(e)).toContain("请求失败");
    expect(diagnostic(e)).not.toContain("private-marker");
  }
  const internal = await error("CREATE_FAILED", { reason: "IMAGE_PULL" }, 500, "image pull failed");
  expect(summary(internal)).toContain("内部错误");
  expect(diagnostic(internal)).not.toContain("image pull failed");
  const old = await readFailure(
    path,
    Response.json(
      { error: { code: "CONFLICT", message: "pool has servers or active sandbox bindings" } },
      { status: 409, headers: { "X-Request-Id": "private-marker" } },
    ),
  );
  expect(old.requestId).toBeUndefined();
  expect(diagnostic(old)).toContain("pool has servers");
  expect(summary(old)).toContain("冲突");
  const broken = await readFailure(
    path,
    new Response("<script>private-marker</script>", { status: 504, headers: { "X-Cluster-Create-Rejected": "true" } }),
  );
  expect(broken.createRejected).toBeTrue();
  expect(summary(broken)).toContain("超时");
  expect(diagnostic(broken)).not.toContain("private-marker");
  expect(failure(new SyntaxError("private-marker")).message).not.toContain("private-marker");
});
test("native proxy failures cannot log out the operator or present Cluster instructions", async () => {
  let logout = 0,
    owned = false;
  const client = new ClusterClient(
    () => "test",
    () => {
      logout++;
    },
    async () =>
      Response.json(
        { error: { code: "UNAUTHORIZED", message: "private-marker" } },
        { status: 401, headers: owned ? { "X-Cluster-Error": "true" } : {} },
      ),
  );
  const read = () => client.request("/api/v1/sandboxes/s/proxy/v1/sandboxes/native").catch(failure);
  const first = (await read()) as ClusterApiError;
  expect(first.native).toBeTrue();
  expect(first.code).toBeUndefined();
  expect(summary(first)).toContain("节点");
  expect(logout).toBe(0);
  owned = true;
  expect(await read()).toMatchObject({ code: "UNAUTHORIZED", native: false });
  expect(logout).toBe(1);
});
test("a count allocation rejection preserves its reason and trace and never sends the native POST", async () => {
  const calls: string[] = [];
  const client = new ClusterClient(
    () => "test",
    () => {},
    async (path) => {
      calls.push(path);
      return Response.json(problemBody("NO_CAPACITY", "pool is not active", { reason: "POOL_INACTIVE" }), {
        status: 409,
        headers: { "X-Request-Id": id },
      });
    },
  );
  await expect(
    client.createSandbox("p", "count", {
      sandbox_id: "s",
      sandbox: { image: { uri: "a" } },
      resources: { cpu: 1, gpuCount: 0, diskGb: 1, memoryMb: 1 },
    }),
  ).rejects.toMatchObject({
    status: 409,
    code: "NO_CAPACITY",
    params: { reason: "POOL_INACTIVE" },
    createRejected: true,
    requestId: id,
  });
  expect(calls).toEqual(["/api/v1/pools/p/sandboxes/s/allocate"]);
});
test("a native count 202 confirms the ID, while missing IDs and legacy timeouts stay unconfirmed", async () => {
  const proxy = "/api/v1/sandboxes/s/proxy";
  let result = Response.json({ id: "native" }, { status: 202 });
  const client = new ClusterClient(
    () => "test",
    () => {},
    async (path) =>
      path.endsWith("/allocate") ? Response.json({ proxy_url: proxy, allocation_etag: "original" }) : result,
  );
  const create = () =>
    client.createSandbox("p", "count", {
      sandbox_id: "s",
      sandbox: { image: { uri: "a" } },
      resources: { cpu: 1, gpuCount: 0, diskGb: 1, memoryMb: 1 },
    });
  expect(await create()).toEqual({ id: "native" });
  result = Response.json({}, { status: 202, headers: { "X-Request-Id": id } });
  const missing = (await create().catch(failure)) as LocalError;
  expect(missing).toMatchObject({ code: "CREATE_UNKNOWN", requestId: id });
  expect(summary(missing)).toContain("勿重复创建");
  setLanguage("en-US");
  expect(summary(missing)).toContain("Do not submit again");
  for (const status of [408, 499, 500, 502, 503, 504]) {
    result = new Response(null, { status, headers: { "X-Cluster-Create-Rejected": "true" } });
    expect(creationRejected(await create().catch(failure), "count")).toBeFalse();
  }
  result = Response.json(
    { code: "DOCKER::SANDBOX_START_FAILED" },
    { status: 500, headers: { "X-Cluster-Create-Rejected": "true" } },
  );
  expect(creationRejected(await create().catch(failure), "count")).toBeTrue();
});
test("an uncertain receipt keeps its real trace and never triggers a retry", async () => {
  let calls = 0;
  const client = new ClusterClient(
    () => "test",
    () => {},
    async () => {
      calls++;
      return Response.json({ state: "uncertain" }, { status: 202, headers: { "X-Request-Id": id } });
    },
  );
  const result = await client
    .createSandbox("p", "resources", {
      sandbox_id: "s",
      sandbox: { image: { uri: "a" } },
      resources: { cpu: 1, gpuCount: 0, diskGb: 1, memoryMb: 1 },
    })
    .catch(failure);
  expect(result).toBeInstanceOf(LocalError);
  expect(result).toMatchObject({ code: "CREATE_UNKNOWN", requestId: id });
  expect(calls).toBe(1);
});
test("a Cluster 404 during a count deletion is not a native absence receipt", async () => {
  const calls: string[] = [];
  const client = new ClusterClient(
    () => "key",
    () => {},
    async (path) => {
      calls.push(path);
      return Response.json(problemBody("PROXY_ERROR", "OpenSandbox Server not found", { reason: "SERVER_MISSING" }), {
        status: 404,
        headers: { "X-Cluster-Error": "true" },
      });
    },
  );
  await expect(
    client.deleteSandbox({
      sandbox_id: "s",
      provider_sandbox_id: "native",
      allocation_mode: "count",
      proxy_url: "/api/v1/sandboxes/s/proxy",
      allocation_etag: "snapshot",
    }),
  ).rejects.toMatchObject({ status: 404, native: false });
  expect(calls).toEqual(["/api/v1/sandboxes/s/proxy/v1/sandboxes/native"]);
});
test("native details omit error text, credentials and command arguments", async () => {
  const { nativeDetails } = await import("../api/native-details");
  const result = nativeDetails({
    id: "s",
    status: { state: "Failed", reason: "private-marker", message: "private-marker" },
    resourceLimits: { cpu: "500m", disk: "private-marker" },
    entrypoint: ["private-marker"],
    env: { KEY: "private-marker" },
    image: { auth: { password: "private-marker" } },
  });
  expect(result).toMatchObject({ id: "s", status: { state: "Failed" }, resourceLimits: { cpu: "500m" } });
  expect(JSON.stringify(result)).not.toContain("private-marker");
});
