import { afterAll, expect, test } from "bun:test";
import { createCluster, createSandboxesModule } from "@mothership/sandboxes";
import { openDatabase } from "../db/database";
import { enterpriseFixture } from "./enterprise-fixture";

const enabled = process.env.MOTHERSHIP_WORKSPACE_LIVE === "1";
const database = enabled && process.env.MOTHERSHIP_TEST_DATABASE_URL ? openDatabase(process.env.MOTHERSHIP_TEST_DATABASE_URL) : null;
afterAll(() => database?.client.end());

test.skipIf(!database)("real workspace data survives compute replacement and business-owned cleanup erases its whole directory", async () => {
  const image = process.env.DSH_IMAGE!, poolId = process.env.CLUSTER_POOL!;
  const cluster = createCluster({url: new URL(process.env.CLUSTER_URL!), key: process.env.CLUSTER_KEY!, poolId,
    cpu: 0.5, memoryMb: 512, diskGb: 1, relaySecret: "isolated-live-workspace-secret"});
  const f = await enterpriseFixture(database!.db);
  const module = createSandboxesModule({db: database!.db, identity: f.identity, cluster, poolId, image, persistent: true,
    cpu: 0.5, memoryMb: 512, diskGb: 1});
  const {organizationId,memberId} = f.scope;
  const run = async (args: string[]) => {
    const p = Bun.spawn(["docker","exec",process.env.MOTHERSHIP_TEST_NODE_CONTAINER ?? "mothership-sandbox-node-1",...args],{stdout:"pipe",stderr:"pipe"});
    const out = await new Response(p.stdout).text(), err = await new Response(p.stderr).text();
    if (await p.exited) throw new Error("Live node command failed: " + err);
    return out.trim();
  };
  let workspace = await module.service.assign(f.actor, organizationId, memberId, {startNow:true,expiresAt:new Date(Date.now()+600000).toISOString()});
  const id = workspace.id, root = "/workspace/workspaces/" + id;
  const settle = async () => {
    for(let i=0;i<80;i++){
      await module.service.reconcileSuspensions();
      const rows = await module.service.list(f.actor,organizationId);
      const current = rows.find(w=>w.id===id);
      if(!current || !current.operation) return current;
      if(current.error) throw new Error(current.error);
      await Bun.sleep(500);
    }
    throw new Error("Workspace operation did not settle");
  };
  const container = async () => {
    const current = await module.service.get(f.actor,organizationId,id);
    const value=await run(["docker","ps","--filter","label=opensandbox.io/id="+current.providerId,"--format","{{.ID}}"]);
    expect(value).toMatch(/^[0-9a-f]{12}$/);
    return value;
  };
  try {
    await settle();
    const original = await container();
    let booted = false;
    for(let i=0;i<60;i++){try{await run(["docker","exec",original,"test","-d","/data/workspace"]);booted=true;break;}catch{}await Bun.sleep(500);}
    expect(booted).toBe(true);
    await run(["docker","exec",original,"sh","-c","printf '%s' \"$1\" > /data/workspace/.live-storage-probe","--",id]);
    await module.service.perform(f.actor,organizationId,id,"stop");
    expect(await settle()).toMatchObject({state:"stopped"});
    await module.service.perform(f.actor,organizationId,id,"start");
    expect(await settle()).toMatchObject({state:"ready"});
    const replacement = await container();
    expect(replacement).not.toBe(original);
    expect(await run(["docker","exec",replacement,"cat","/data/workspace/.live-storage-probe"])).toBe(id);
    const mounts=JSON.parse(await run(["docker","inspect",replacement,"--format","{{json .Mounts}}"]));
    expect(mounts.some((mount:{Source:string;Destination:string})=>mount.Source===root+"/data"&&mount.Destination==="/data")).toBe(true);
    await run(["mkdir",root+"/custom-cache"]);await run(["touch",root+"/custom-cache/probe"]);
    await module.service.perform(f.actor,organizationId,id,"delete");
    expect(await settle()).toBeUndefined();
    expect(await run(["sh","-c","find \"$1\" -mindepth 1 | wc -l","--",root])).toBe("0");
    await run(["rmdir",root]);
  } finally {
    const remaining=(await module.service.list(f.actor,organizationId)).find(w=>w.id===id);
    if(remaining){await module.service.perform(f.actor,organizationId,id,"delete");await settle();}
  }
},120000);
