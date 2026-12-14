import { expect, test } from "bun:test";
import { createCluster } from "@mothership/sandboxes";

test("workspace data always binds its data child and cleanup has no layout selector", async () => {
  const requests: {path: string; body: any}[] = [];
  const instanceId = crypto.randomUUID(), workspaceId = crypto.randomUUID();
  const upstream = Bun.serve({hostname: "127.0.0.1", port: 0, async fetch(req) {
    requests.push({path: new URL(req.url).pathname, body: await req.json()});
    if (req.method === "DELETE") return new Response(null, {status: 204});
    return Response.json({sandbox_id: instanceId, pool_id: "pool", server_id: "node", state: "active", provider_sandbox_id: "native", expires_at: Date.now() + 60_000});
  }});
  try {
    const client = createCluster({url: upstream.url, key: "test", poolId: "pool", cpu: 1, memoryMb: 1024, diskGb: 5, relaySecret: "test"});
    await client.create({instanceId, workspaceId, image: "trusted:test", persistent: true});
    expect(requests[0]!.body.resources.volumes).toEqual([{name: "dsh-home", source: `workspaces/${workspaceId}/data`, target: "/data"}]);
    await client.runtime.native("node", "/v1/sandboxes/helper", {method: "DELETE", body: JSON.stringify({image: "trusted:test"})}, '"node-config"');
    expect(requests[1]!.body).toEqual({image: "trusted:test"});
    expect(requests[1]!.path).toBe("/api/v1/servers/node/proxy/v1/sandboxes/helper");
    await client.create({instanceId, workspaceId, image: "trusted:test", persistent: true});
    expect(requests[2]!.body.resources.volumes[0].source).toBe(`workspaces/${workspaceId}/data`);
  } finally { await upstream.stop(true); }
});

test("Mothership initializes its built-in policy through generic Cluster CRUD", async () => {
  const writes: {path: string; body: unknown}[] = [];
  const upstream = Bun.serve({hostname: "127.0.0.1", port: 0, async fetch(req) {
    if (req.method === "GET") return Response.json([]);
    writes.push({path: new URL(req.url).pathname, body: await req.json()});
    return Response.json({});
  }});
  try {
    const client = createCluster({url: upstream.url, key: "test", poolId: "default", cpu: 1, memoryMb: 1024, diskGb: 5, relaySecret: "test"});
    await client.runtime.initialize("default");
    expect(writes).toEqual([{path: "/api/v1/pools", body: {
      id: "default", name: "内置池", tags: ["usage:workspace"], scheduling_mode: "count", default_lease_seconds: 2592000, max_lease_seconds: 94608000,
    }}]);
  } finally { await upstream.stop(true); }
});

test("concurrent built-in initialization accepts a matching pool created by another caller", async () => {
  const ready=Promise.withResolvers<void>();let reads=0;
  let pool: {id:string;tags:string[];schedulingMode:string;defaultLeaseSeconds:number;maxLeaseSeconds:number}|undefined;
  const upstream=Bun.serve({hostname:"127.0.0.1",port:0,async fetch(req){
    if(req.method==="GET"){
      if(pool)return Response.json([pool]);
      if(++reads===2)ready.resolve();await ready.promise;return Response.json([]);
    }
    if(pool)return new Response(null,{status:409});
    pool={id:"default",tags:["usage:workspace"],schedulingMode:"count",defaultLeaseSeconds:2592000,maxLeaseSeconds:94608000};
    return Response.json({});
  }});
  try{
    const client=createCluster({url:upstream.url,key:"test",poolId:"default",cpu:1,memoryMb:1024,diskGb:5,relaySecret:"test"});
    await Promise.all([client.runtime.initialize("default"),client.runtime.initialize("default")]);
    expect(pool?.id).toBe("default");
  }finally{await upstream.stop(true);}
});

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
      consoleOrigin: new URL("https://console.example.test/workbench"),
      cloudRelease: { origin: new URL("https://runtime.example.test"),
        descriptor: { format: 1, bootstrapApi: 1, dshVersion: "1.0.0", sha256: "a".repeat(64), bytes: 1024 } },
    });
    await client.create({ instanceId: id, workspaceId: crypto.randomUUID(), image: "mothership-dsh:fixture", persistent: false });
    expect(body?.sandbox).toEqual({ image: { uri: "mothership-dsh:fixture" }, entrypoint: ["node", "--disable-sigusr1", "/opt/mothership/bootstrap.mjs"] });
    expect(body?.resources.environment.MOTHERSHIP_DSH_INSTANCE_ID).toBe(id);
    expect(JSON.parse(body!.resources.environment.MOTHERSHIP_DSH_INITIAL_RELEASE!)).toMatchObject({ sha256: "a".repeat(64) });
    expect(body?.resources.environment.MOTHERSHIP_RESOURCE_TOKEN).toStartWith(id + ".");
    expect(body?.resources.environment.MOTHERSHIP_CONSOLE_URL).toBe("https://console.example.test");
    expect(JSON.stringify(body)).not.toContain("platform-secret");
  } finally {
    await upstream.stop(true);
  }
});

test("legacy classification is one-time and never claims newly untagged or unknown-purpose pools", async () => {
  const pools = [
    {id:"default",tags:null as string[]|null,schedulingMode:"count",defaultLeaseSeconds:3600,maxLeaseSeconds:7200},
    {id:"legacy-custom",tags:null as string[]|null,schedulingMode:"resources",defaultLeaseSeconds:60,maxLeaseSeconds:600},
    {id:"new-untagged",tags:[] as string[]|null,schedulingMode:"count",defaultLeaseSeconds:60,maxLeaseSeconds:600},
    {id:"other-purpose",tags:["usage:future"] as string[]|null,schedulingMode:"count",defaultLeaseSeconds:60,maxLeaseSeconds:600},
  ];
  let writes=0;
  const upstream=Bun.serve({hostname:"127.0.0.1",port:0,async fetch(req){
    if(req.method==="GET")return Response.json(pools);
    const id=new URL(req.url).pathname.split("/").at(-1),pool=pools.find(p=>p.id===id);
    if(!pool)return new Response(null,{status:404});
    writes++;Object.assign(pool,await req.json());return Response.json(pool);
  }});
  try{
    const client=createCluster({url:upstream.url,key:"test",poolId:"default",cpu:1,memoryMb:1024,diskGb:5,relaySecret:"test"});
    await client.runtime.initialize("default");
    expect(pools.map(p=>p.tags)).toEqual([["usage:workspace"],["usage:workspace"],[],["usage:future"]]);
    expect(pools[0]).toMatchObject({defaultLeaseSeconds:3600,maxLeaseSeconds:7200});
    await client.runtime.initialize("default");
    expect(writes).toBe(2);
  }finally{await upstream.stop(true);}
});
