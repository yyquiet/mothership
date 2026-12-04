import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const configureUrl = new URL("../../../deploy/configure.ts", import.meta.url).href;
const configUrl = new URL("../config.ts", import.meta.url).href;

/** Runs configuration in its own process and directory so tests never rewrite operator-owned files. */
async function configured(input: Record<string,string>, run: (directory:string) => Promise<void>, env = process.env) {
  const directory = mkdtempSync(join(tmpdir(),"mothership-resource-config-"));
  try {
    const child = Bun.spawn([process.execPath,"--no-env-file","-e","const {configure}=await import(process.argv[1]);await configure(JSON.parse(process.argv[2]));",configureUrl,JSON.stringify(input)], {
      cwd:directory,env:{...env,STACK_ENV:"deploy/private/compose.env"},stdout:"pipe",stderr:"pipe",
    });
    const error = await new Response(child.stderr).text();
    const code = await child.exited;
    if(code) throw new Error(error);
    await run(directory);
  } finally { rmSync(directory,{recursive:true,force:true}); }
}
const envValues = (text:string) => Object.fromEntries(text.trim().split("\n").map(line => {
  const match=/^([A-Z][A-Z0-9_]*)='(.*)'$/.exec(line)!;
  return [match[1]!,match[2]!];
}));

test("the configure fixture ignores an inherited absolute STACK_ENV path", async () => {
  const outer = mkdtempSync(join(tmpdir(), "mothership-resource-config-sentinel-"));
  const sentinel = join(outer, "compose.env");
  const original = "# fixture sentinel\n";
  try {
    writeFileSync(sentinel, original);
    await configured({}, async directory => {
      expect((await Bun.file(sentinel).text()) === original).toBe(true);
      expect(await Bun.file(join(directory, "deploy/private/compose.env")).exists()).toBe(true);
    }, { ...process.env, STACK_ENV: sentinel });
  } finally {
    rmSync(outer, { recursive: true, force: true });
  }
});

test("deployment config provides distinct builtin node identities, credentials, listeners and storage config", async () => {
  await configured({ NODE_ID:"workspace-node",TOOL_NODE_ID:"tool-node",CLUSTER_POOL:"workspaces",TOOL_CLUSTER_POOL:"tools",
    NODE_KEY:"workspace_test_key",TOOL_NODE_KEY:"tool_test_key" }, async directory => {
    const app=envValues(await Bun.file(join(directory,"deploy/app.env")).text());
    expect(app).toMatchObject({CLUSTER_POOL:"workspaces",CLUSTER_NODE:"workspace-node",TOOL_CLUSTER_POOL:"tools",TOOL_CLUSTER_NODE:"tool-node"});
    expect(app).toMatchObject({MOTHERSHIP_SKILL_ARTIFACT_DIR:"data/skills",MOTHERSHIP_MCP_RUNNER_IMAGE:"mothership-mcp-runner:1.0.0"});
    expect(app).not.toHaveProperty("MOTHERSHIP_MCP_ENDPOINTS");
    expect(app).not.toHaveProperty("TOOL_NODE_KEY");
    const tool=await Bun.file(join(directory,"deploy/private/tool-sandbox.toml")).text();
    expect(tool).toContain('api_key = "tool_test_key"');
    expect(tool).toContain('host_ip = "tool-sandbox-node"');
    expect(tool).not.toContain("workspace_test_key");
    const workspace=await Bun.file(join(directory,"deploy/sandbox.toml")).text();
    expect(workspace).toContain('api_key = "workspace_test_key"');
    const compose=envValues(await Bun.file(join(directory,"deploy/private/compose.env")).text());
    expect(Number(compose.TOOL_SANDBOX_PORT_MIN)).toBeGreaterThan(Number(compose.SANDBOX_PORT_MAX));
    expect(JSON.parse(await Bun.file(join(directory,"deploy/private/tool-daemon.json")).text()).bip).not.toBe(
      JSON.parse(await Bun.file(join(directory,"deploy/daemon.json")).text()).bip);
  });
});

test("deployment rejects overlapping domain identities or node port ranges", async () => {
  const invalidInputs: Record<string,string>[] = [{TOOL_CLUSTER_POOL:"default"},{TOOL_NODE_ID:"local-node"},{TOOL_SANDBOX_PORT_MIN:"19250",TOOL_SANDBOX_PORT_MAX:"19350"}];
  for(const invalid of invalidInputs)
    await expect(configured(invalid,async()=>{})).rejects.toThrow();
});

test("deployment rejects shared volumes across the two node storage boundaries", async () => {
  const inputs: Record<string, string>[] = [
    { TOOL_WORKSPACE_VOLUME: "mothership-workspace" },
    { TOOL_DOCKER_VOLUME: "mothership-docker" },
    { TOOL_OPENSANDBOX_VOLUME: "mothership-opensandbox" },
    { WORKSPACE_VOLUME: "shared-data", TOOL_WORKSPACE_VOLUME: "shared-data" },
    { TOOL_DOCKER_VOLUME: "mothership-workspace" },
  ];
  for (const input of inputs) await expect(configured(input, async () => {})).rejects.toThrow("volume");
  await configured({ WORKSPACE_VOLUME: "workspace-data", TOOL_WORKSPACE_VOLUME: "tool-data" }, async () => {});
});

test("application config fixes independent domain defaults and rejects coincident builtin identities", async () => {
  const run=async(extra:Record<string,string>)=>{
    const child=Bun.spawn([process.execPath,"-e","const {sandboxConfig}=await import(process.argv[1]);console.log(JSON.stringify(sandboxConfig()));",configUrl],{
      env:{...process.env,CLUSTER_URL:"http://localhost:8080",CLUSTER_KEY:"test-key",CLUSTER_POOL:"default",DSH_IMAGE:"trusted:test",...extra},
      stdout:"pipe",stderr:"pipe",
    });
    const out=await new Response(child.stdout).text(),error=await new Response(child.stderr).text();
    return {code:await child.exited,out,error};
  };
  const result=await run({CLUSTER_NODE:"workspace-node",TOOL_CLUSTER_POOL:"tools",TOOL_CLUSTER_NODE:"tool-node"});
  expect(result.code).toBe(0);
  expect(JSON.parse(result.out)).toMatchObject({poolId:"default",nodeId:"workspace-node",toolPoolId:"tools",toolNodeId:"tool-node"});
  expect((await run({TOOL_CLUSTER_POOL:"default"})).code).not.toBe(0);
  expect((await run({CLUSTER_NODE:"shared",TOOL_CLUSTER_NODE:"shared"})).code).not.toBe(0);
});
