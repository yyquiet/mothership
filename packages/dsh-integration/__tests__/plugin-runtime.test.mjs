import { expect, test } from "bun:test";
import { runtimeClient } from "../image/plugins/runtime.mjs";
import { createRuntimeCredential } from "../image/runtime-credential.mjs";

test("the Host unwraps plugin metadata and receipts, preserves binary downloads and checks structured denials", async () => {
  const token = crypto.randomUUID();
  const binding = { workspaceId: crypto.randomUUID(), instanceId: token };
  const resource = crypto.randomUUID(), version = crypto.randomUUID();
  const base = "/api/v1/runtime/plugins", exact = base + "/catalog/" + resource + "/versions/" + version;
  const bytes = new Uint8Array([0, 255, 128, 13, 10]);
  const reply = data => Response.json({ data, requestId: crypto.randomUUID() });
  let denied = false, unavailable = false;
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    if (request.headers.get("Authorization") !== "Bearer " + token) return new Response(null, { status: 401 });
    const path = new URL(request.url).pathname;
    if (denied) return Response.json({ requestId: crypto.randomUUID(), error: {
      code: "PLUGIN_WORKSPACE_DENIED", message: "Denied", details: { binding },
    } }, { status: 403 });
    if (path === base + "/limits") return reply({ files: 10 });
    if (path === base + "/context") return reply(binding);
    if (path === base + "/required") return reply({ ...binding, items: [{ resourceId: resource, versionId: version }] });
    if (request.method === "POST" && [base + "/policy", base + "/receipts"].includes(path))
      return reply(await request.json());
    if (path === exact + "/download") return new Response(bytes);
    if (path === exact && !unavailable) return reply({ version });
    if (path === exact && unavailable) return Response.json({
      requestId: crypto.randomUUID(), error: { code: "VERSION_UNAVAILABLE", message: "Unknown version" },
    }, { status: 404 });
    return new Response(null, { status: 404 });
  } });
  const runtime = runtimeClient(new AbortController().signal, createRuntimeCredential({
    MOTHERSHIP_RESOURCE_ORIGIN: server.url.origin, MOTHERSHIP_RESOURCE_TOKEN: token,
  }));
  try {
    expect(await runtime.context()).toEqual(binding);
    expect(await runtime.required()).toEqual({ ...binding, items: [{ resourceId: resource, versionId: version }] });
    expect(await runtime.limits()).toEqual({ files: 10 });
    expect(await runtime.policy({ generation: 2 })).toEqual({ generation: 2 });
    expect(await runtime.receipt({ version })).toEqual({ version });
    expect(await runtime.exact(resource, version)).toEqual({ version });
    expect(new Uint8Array(await (await runtime.download(resource, version)).arrayBuffer())).toEqual(bytes);
    unavailable = true;
    await expect(runtime.exact(resource, version)).rejects.toMatchObject({ status: 404, code: "version-unavailable" });
    await expect(runtime.exact(resource, crypto.randomUUID())).rejects.toMatchObject({ status: 503 });
    denied = true;
    await expect(runtime.context()).rejects.toMatchObject({ code: "workspace-denied", status: 403, binding });
  } finally { server.stop(true); }
});
