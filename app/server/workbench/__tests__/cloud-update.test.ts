import { expect, test } from "bun:test";
import { createWorkbench } from "../gateway";

test("cloud updates are pinned to the current release and can recover without a native DSH session", async () => {
  const workspaceId = crypto.randomUUID();
  const organizationId = crypto.randomUUID();
  const instanceId = crypto.randomUUID();
  const digest = "f".repeat(64);
  let owner = true, dispatched = 0;
  const runtime = { api: 1, bootstrapApi: 1, dshVersion: "1.0.0", runningSha256: digest, selectedSha256: digest, operation: null };
  let diagnostic: unknown = { dsh: "ready", runtimeUpdate: runtime };
  let prior: { requestId: string; targetSha256: string; phase: string; errorCode: string | null } | undefined;
  const cluster = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    expect(request.headers.get("x-mothership-relay-key")).toHaveLength(43);
    const path = new URL(request.url).pathname;
    if (path.endsWith("/__mothership/diagnostic")) return Response.json(diagnostic);
    if (path.endsWith("/__mothership/dsh-update")) {
      dispatched++;
      const body = await request.json();
      expect(body.release.sha256).toBe(digest);
      expect(body.expectedInstanceId).toBe(instanceId);
      if (prior && body.requestId === prior.requestId) return Response.json(prior);
      return Response.json({ requestId: body.requestId, targetSha256: digest }, { status: 202 });
    }
    return new Response(null, { status: 503 });
  } });
  try {
    const workbench = createWorkbench({ platformOrigin: new URL("https://console.example.test"),
      identity: { actor: async headers => headers.get("cookie") === "session=owner" ?
        { userId: "owner", name: "Owner", email: "owner@example.test", platformAdmin: true } : null },
      workspaces: {
        ownedTarget: async () => owner ? { instanceId, providerId: "native", memberId: "member",
          expiresAt: new Date(Date.now() + 60_000) } : null,
        adminTarget: async () => { throw Error("Should not authorize via adminTarget"); },
      },
      cluster: { url: cluster.url, key: "cluster" }, relaySecret: "relay",
      domain: "localhost", port: 0, secure: true,
      cloudRelease: { descriptor: { format: 1, bootstrapApi: 1, dshVersion: "1.0.0", sha256: digest, bytes: 10 },
        consoleOrigin: "https://console.example.test" },
    });
    const url = `https://console.example.test/api/organizations/${organizationId}/sandboxes/${workspaceId}/dsh-update`;
    const input = { requestId: crypto.randomUUID(), expectedInstanceId: instanceId,
      expectedRunningSha256: null, expectedRecommendedSha256: digest };
    const call = (body?: unknown, headers: Record<string, string> = {}) => workbench.plugin.handle(new Request(url, {
      method: body ? "POST" : "GET", headers: { "Cookie": "session=owner", "Origin": "https://console.example.test",
        "Content-Type": "application/json", ...headers },
      body: body ? JSON.stringify(body) : undefined,
    }));
    expect(await (await call()).json()).toEqual({ workspaceId, instanceId, dsh: "ready", runningSha256: digest,
      selectedSha256: digest, recommendedSha256: digest, compatible: true, recoveryAllowed: false, operation: null, lastError: null });
    for (const mismatch of [{ api: 2 }, { bootstrapApi: 2 }, { dshVersion: "2.0.0" }]) {
      diagnostic = { dsh: "ready", runtimeUpdate: { ...runtime, ...mismatch } };
      expect(await (await call()).json()).toMatchObject({ compatible: false, recoveryAllowed: false });
      expect((await call(input)).status).toBe(409);
    }
    for (const invalid of [undefined, { ...runtime, runningSha256: "f123f1" }, { ...runtime, operation: {} }, { ...runtime, lastError: "PRIVATE_FAILURE" }]) {
      diagnostic = { dsh: "ready", runtimeUpdate: invalid };
      expect((await call()).status).toBe(503);
      expect((await call(input)).status).toBe(503);
    }
    for (const [phase, errorCode] of [["rollingBack", "START_FAILED"], ["rolledBack", "START_FAILED"],
        ["failed", "INTERRUPTED"], ["failed", "STOP_FAILED"], ["failed", "ROLLBACK_FAILED"]]) {
      const operation = { requestId: crypto.randomUUID(), targetSha256: digest, phase, errorCode };
      const ready = phase === "rolledBack";
      diagnostic = { dsh: ready ? "ready" : "failed",
        runtimeUpdate: { ...runtime, runningSha256: ready ? digest : null, operation } };
      expect(await (await call()).json()).toMatchObject({ operation, recoveryAllowed: phase === "failed" });
    }
    for (const lastError of ["DOWNLOAD_FAILED", "INTEGRITY_FAILED", "START_FAILED", "ROLLBACK_FAILED", "STOP_FAILED",
      "RELEASE_CHANGED", "INTERRUPTED", "INCOMPATIBLE_BASE"]) {
      diagnostic = { dsh: "failed", runtimeUpdate: { ...runtime, runningSha256: null, selectedSha256: null, lastError } };
      expect(await (await call()).json()).toMatchObject({ lastError, operation: null, recoveryAllowed: true });
    }
    diagnostic = { dsh: "failed", runtimeUpdate: { ...runtime, runningSha256: null } };
    expect(await (await call()).json()).toMatchObject({ dsh: "failed", recoveryAllowed: true, recommendedSha256: digest });
    expect((await call(input, { Origin: "https://other.example.test" })).status).toBe(403);
    expect((await call({ ...input, expectedRecommendedSha256: "f123f1" })).status).toBe(422);
    expect((await call(input, { "Content-Type": "text/plain" })).status).toBe(415);
    expect((await call({ ...input, extra: "x".repeat(1024) })).status).toBe(413);
    const malformed = await workbench.plugin.handle(new Request(url, {
      method: "POST", headers: { "Cookie": "session=owner", "Origin": "https://console.example.test",
        "Content-Type": "application/json" }, body: "{",
    }));
    expect(malformed.status).toBe(400);
    expect((await call({ ...input, expectedRecommendedSha256: "b".repeat(64) })).status).toBe(409);
    expect((await call({ ...input, expectedInstanceId: crypto.randomUUID() })).status).toBe(409);
    expect(dispatched).toBe(0);
    expect((await call(input)).status).toBe(202);
    expect(dispatched).toBe(1);
    // A later operation can replace the latest diagnostic, while Bootstrap still retains the receipt.
    prior = { requestId: input.requestId, targetSha256: digest, phase: "rolledBack", errorCode: "START_FAILED" };
    diagnostic = { dsh: "ready", runtimeUpdate: { ...runtime, operation: { ...prior, requestId: crypto.randomUUID(),
      phase: "ready", errorCode: null } } };
    expect(await (await call(input)).json()).toEqual(prior);
    owner = false;
    expect((await call(input)).status).toBe(404);
    expect(dispatched).toBe(2);
  } finally { await cluster.stop(true); }
});
