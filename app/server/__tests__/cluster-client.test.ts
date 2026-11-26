import { expect, test } from "bun:test";
import { createCluster } from "@mothership/sandboxes";

test("OpenSandbox receives the native DSH entrypoint and an instance-scoped credential", async () => {
  let body: { sandbox: { image: { uri: string }; entrypoint: string[] }; resources: { environment: Record<string, string> } } | undefined;
  const id = crypto.randomUUID();
  const upstream = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    body = await req.json();
    return Response.json({ sandbox_id:id,pool_id:"pool",server_id:"node",state: "active", provider_sandbox_id: "native", expires_at: Date.now() + 60_000 });
  } });
  try {
    const client = createCluster({
      url: upstream.url, key: "mock-key", poolId: "pool", cpu: 1, memoryMb: 1024, diskGb: 5, relaySecret: "platform-secret",
      resourceOrigin: new URL("https://runtime.example.test"),
    });
    await client.create({ instanceId: id, workspaceId: crypto.randomUUID(), image: "mothership-dsh:fixture", persistent: false });
    expect(body?.sandbox).toEqual({ image: { uri: "mothership-dsh:fixture" }, entrypoint: ["node", "/opt/mothership/bootstrap.mjs"] });
    expect(body?.resources.environment.MOTHERSHIP_RESOURCE_TOKEN).toStartWith(id + ".");
    expect(JSON.stringify(body)).not.toContain("platform-secret");
  } finally {
    await upstream.stop(true);
  }
});
