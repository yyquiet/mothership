import { expect, test } from "bun:test";
import { createToolSandboxRuntime } from "../../index";

test("tool sandbox allocation checks pool purpose and forwards just runner protocol headers", async () => {
  const id = crypto.randomUUID();
  let tags = ["usage:workspace"], creates = 0, removes = 0;
  let creation: { resources: object; sandbox: object } | undefined;
  const cluster = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    const path = new URL(request.url).pathname;
    expect(request.headers.get("Authorization")).toBe("Bearer cluster-only");
    if (path === "/api/v1/pools") return Response.json([{ id: "tools", tags, name: "Tools", status: "active",
      schedulingMode: "count", defaultLeaseSeconds: 1800, maxLeaseSeconds: 7200 }]);
    if (path === "/api/v2/pools/tools/sandboxes") {
      creates++;
      creation = await request.json();
      return Response.json({ sandbox_id: id, provider_sandbox_id: "native-1", pool_id: "tools", server_id: "tool-node",
        state: "active", expires_at: Date.now() + 100_000 }, { status: 201 });
    }
    if (path === "/api/v1/sandboxes/" + id + "/proxy/v1/sandboxes/native-1/proxy/3081/mcp") {
      expect(request.headers.get("Cookie")).toBeNull();
      expect(request.headers.get("X-Mothership-Runner-Key")).toBe("runner-only");
      expect(request.headers.get("mcp-session-id")).toBe("runner-session");
      expect(await request.text()).toBe("protocol body");
      return new Response("stream data", { headers: { "Content-Type": "text/event-stream" } });
    }
    if (path === "/api/v2/sandboxes/" + id && request.method === "DELETE")
      return new Response(null, { status: ++removes === 1 ? 202 : 204 });
    return new Response(null, { status: 404 });
  } });
  try {
    const runtime = createToolSandboxRuntime({ url: cluster.url, key: "cluster-only", poolId: "tools" });
    const input = { id, image: "trusted:runner", entrypoint: ["node", "/opt/mothership/mcp-runner.mjs"],
      environment: { MOTHERSHIP_MCP_CONFIG: "encoded", MOTHERSHIP_MCP_RUNNER_KEY: "runner-only" } };
    await expect(runtime.launch(input)).rejects.toThrow();
    expect(creates).toBe(0);
    tags = ["usage:tool"];
    const allocation = await runtime.launch(input);
    expect(creation?.resources).toMatchObject({ environment: input.environment });
    expect(creation?.resources).not.toHaveProperty("volumes");
    expect(creation?.sandbox).toEqual({ image: { uri: "trusted:runner" }, entrypoint: input.entrypoint });
    const response = await runtime.forward(allocation, { port: 3081, path: "/mcp", method: "POST", body: "protocol body",
      headers: { Cookie: "never", Authorization: "Bearer other", "X-Mothership-Runner-Key": "runner-only", "mcp-session-id": "runner-session" } });
    expect(await response.text()).toBe("stream data");
    expect(await runtime.remove(id)).toBeFalse();
    expect(await runtime.remove(id)).toBeTrue();
  } finally { await cluster.stop(true); }
});
