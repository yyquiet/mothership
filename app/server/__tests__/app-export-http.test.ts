import { expect, test } from "bun:test";
import { wrapApiResponse } from "@mothership/api/server";
import { exportRoutes, defaultArchiveLimits, type AppExportService, type AppExportContext } from "@mothership/plugins";
import { createApp } from "../app";

const uuid = () => crypto.randomUUID();
const identity = { workspaceId: uuid(), organizationId: uuid(), memberId: uuid(), userId: uuid(), instanceId: uuid() };
const scope = { ...identity, generation: uuid(), workspaceKind: "cloud" as const };
const verify = async () => true;
const browser = { identity, workspaceKind: "cloud" as const, verify, issueProof: () => "proof" };

test("export HTTP contracts separate browser confirmation, runtime receipts and owner downloads", async () => {
  const id = uuid(),
    token = "1".repeat(64),
    sha256 = "2".repeat(64);
  let seenTrace = "",
    count = 0;
  const service: Partial<AppExportService> = {
    async claim(runtime, previewId) {
      expect(runtime.identity).toEqual(identity);
      expect(previewId).toBe(id);
      return { state: "waiting" };
    },
    async uploadPart(runtime, jobId, part, data) {
      expect(runtime.identity).toEqual(identity);
      expect(runtime.token).toBe(token);
      expect(jobId).toBe(id);
      expect(data.sha256).toBe(sha256);
      expect(await new Response(data.body).text()).toBe("one");
      seenTrace = runtime.requestId;
      count++;
      return { part };
    },
    async list(ctx, limit, offset) {
      expect(ctx.identity).toMatchObject(scope);
      expect(limit).toBe(20);
      expect(offset).toBe(20);
      return {
        items: [],
        total: 20,
        enabled: true,
        limits: { maxBundles: 50, maxBytes: 500 * 1024 ** 2, partBytes: 128 * 1024 ** 2 },
      };
    },
    async download(ctx, jobId) {
      expect(jobId).toBe(id);
      expect(ctx.identity).toMatchObject(scope);
      return { size: 3, body: new Response("raw").body!, filename: "agent.tar.gz" };
    },
  };
  const routes = exportRoutes({
    service: service as AppExportService,
    limits: defaultArchiveLimits,
    brand: async () => ({ brand: {}, brandFallback: false }),
    resolveRuntime: async (req) => (req.headers.get("authorization") === "Bearer runtime" ? identity : null),
    browserScope: async () => scope,
    consoleContext: async (request, target): Promise<AppExportContext | null> =>
      request.headers.has("cookie") && target.workspaceId === scope.workspaceId
        ? { identity: scope, verify, requestId: "" }
        : null,
  });
  const app = createApp(routes.plugin);
  const claim = (body: unknown, headers: Record<string, string> = {}) =>
    app.handle(
      new Request("http://localhost/api/v1/runtime/app-exports/claims", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer runtime", ...headers },
        body: JSON.stringify(body),
      }),
    );
  expect((await claim({ previewId: id }, { authorization: "" })).status).toBe(401);
  expect((await claim({ previewId: id }, { origin: "http://localhost" })).status).toBe(403);
  for (const invalid of [{ previewId: "bad" }, {}, { previewId: id, workspaceId: uuid() }])
    expect((await claim(invalid)).status).toBe(422);
  const pending = await claim({ previewId: id });
  expect(pending.headers.get("Cache-Control")).toBe("no-store");
  expect((await pending.json()).data).toEqual({ state: "waiting" });
  const path = "http://localhost/api/v1/runtime/app-exports/" + id + "/uploads/1";
  const headers = {
    authorization: "Bearer runtime",
    "content-length": "3",
    "content-type": "application/octet-stream",
    "x-mothership-export-token": token,
    "x-mothership-part-sha256": sha256,
  };
  const upload = (patch: Record<string, string>) =>
    app.handle(new Request(path, { method: "PUT", body: "one", headers: { ...headers, ...patch } }));
  expect((await upload({ authorization: "" })).status).toBe(401);
  expect((await upload({ origin: "http://localhost" })).status).toBe(403);
  expect((await upload({ "x-mothership-export-token": "" })).status).toBe(401);
  expect((await upload({ "x-mothership-part-sha256": "invalid" })).status).toBe(422);
  const receipt = await upload({});
  expect(await receipt.json()).toMatchObject({ data: { part: 1 }, requestId: seenTrace });
  expect(count).toBe(1);
  const owner = "?organizationId=" + scope.organizationId + "&workspaceId=" + scope.workspaceId + "&source=cloud";
  const history = "http://localhost/api/app-exports" + owner + "&offset=";
  const page = (offset: string) => app.handle(new Request(history + offset, { headers: { cookie: "session=ok" } }));
  expect(await (await page("20")).json()).toMatchObject({ data: { total: 20 } });
  expect((await page("-1")).status).toBe(422);
  const recent = "http://localhost/api/v1/workbench/app-exports?offset=";
  expect((await routes.browser(new Request(recent + "20"), browser)).status).toBe(200);
  expect((await routes.browser(new Request(recent + "1e6"), browser)).status).toBe(422);
  const url = "http://localhost/api/app-exports/" + id + "/download" + owner;
  expect((await app.handle(new Request(url))).status).toBe(401);
  const download = await app.handle(new Request(url, { headers: { cookie: "session=ok" } }));
  expect(download.headers.get("content-type")).toBe("application/gzip");
  expect(download.headers.get("content-disposition")).toContain("attachment");
  expect(download.headers.get("cache-control")).toBe("no-store");
  expect(download.headers.get("x-request-id")).toBeTruthy();
  expect(await download.text()).toBe("raw");
  const request = new Request("http://localhost/api/v1/workbench/app-exports/" + id + "/download");
  const result = await routes.browser(request, browser);
  expect(await result.text()).toBe("raw");
  const invalid = new Request("http://localhost/api/v1/workbench/app-exports", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{",
  });
  const response = await wrapApiResponse(
    invalid,
    await routes.browser(invalid, browser),
    "/api/v1/workbench/*",
    performance.now(),
  );
  expect(response.status).toBe(400);
  expect((await response.json()).error.code).toBe("INVALID_JSON");
});
