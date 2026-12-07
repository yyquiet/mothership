import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";

const provider = "@local/composition-provider", consumer = "@local/composition-consumer";
/** Exercise the real Author Remote, exact uploaded bytes, native Host services and native Client startup graph. */
export async function nativeCompositionProbe({ author, rpc, graph, home, upload, uploaded }) {
  for (const [name, role] of [[provider, "Provider"], [consumer, "Consumer"]]) {
    const project = join("/data/workspace", "composition-" + role.toLowerCase());
    await mkdir(project, { recursive: true });
    const service = "mothershipComposition" + role;
    const manifest = { name, version: "1.0.0", type: "module", exports: { ".": "./host.mjs", "./client": "./client.js" },
      engines: { dsh: "0.2.2-rc.5" }, peerDependencies: { "@deepseek-ai/dsh-typert-protocol": "0.2.2-rc.5" },
      ...(role === "Consumer" ? { dependencies: { [provider]: "1.0.0" } } : {}),
      dsh: { bundle: { patch: "./patch.json" }, client: { platform: "web", inject: role === "Consumer" ? [provider] : [] } } };
    await writeFile(join(project, "package.json"), JSON.stringify(manifest));
    await writeFile(join(project, "patch.json"), JSON.stringify([{ insert: [{ id: "composition-" + role.toLowerCase(), name }] }]));
    await writeFile(join(project, "host.mjs"), `import {TypertRemoteService} from '@deepseek-ai/dsh-typert-protocol';
class Probe extends TypertRemoteService { constructor(ctx){super(ctx,${JSON.stringify(service)})} status(){return ${role === "Provider" ? "{ready:'composition-provider-ready'}" : "{ready:this.ctx.mothershipCompositionProvider.status().ready}"}} }
export const inject=${JSON.stringify(role === "Consumer" ? ["typert", "mothershipCompositionProvider"] : ["typert"])};
export function apply(ctx){ctx.plugin(Probe);ctx.effect(()=>ctx.typert.register({package:${JSON.stringify(name)},face:'host',schemas:[],model:{services:[],events:[],objects:[]},invocations:[{id:${JSON.stringify(name + "#" + service + "/status")},service:${JSON.stringify(service)},namespace:${JSON.stringify(service)},method:'status',invocation:{kind:'direct'},parameters:[],result:{mode:'src-json'}}]}));}`);
    await writeFile(join(project, "client.js"), `window.__ModuleLoader__.load({id:${JSON.stringify(name)},factory:load=>{${role === "Provider" ? "return {marker:()=> 'composition-client-ready',apply(){}};" : `const provider=load(${JSON.stringify(provider)});return {apply(){document.documentElement.dataset.mothershipCompositionProbe=provider.marker();void fetch('/__probe/composition-client',{method:'POST',body:provider.marker()});}};`}}});`);
  }
  const composition = { target: { packageName: "@local/composition-bundle", packageVersion: "1.0.0" },
    sources: ["provider", "consumer"].map(role => ({ projectId: "workspace/composition-" + role, entryIds: ["composition-" + role] })) };
  for (const source of composition.sources) assert.equal((await author("source", { projectId: source.projectId })).ok?.components.items.length, 1);
  const result = await author("compose", { composition });
  assert(result.ok, JSON.stringify(result));
  const preview = result.ok;
  assert.deepEqual(preview.components.items.map(row => row.id), ["composition-provider", "composition-consumer"]);
  assert.equal((await author("upload", { composition, expected: { sha256: preview.sha256, size: preview.size }, auth: upload })).ok?.submissionId, upload.id);
  const bytes = uploaded();
  assert(bytes?.length);
  assert.equal(createHash("sha256").update(bytes).digest("hex"), preview.sha256);
  const spec = join(home, "composition-native-probe.tgz");
  await writeFile(spec, bytes);
  const installed = await rpc("pluginManager/installBundle", { spec, options: { expected: { name: composition.target.packageName, version: "1.0.0" } } });
  assert.equal(installed.application, "applied", JSON.stringify(installed));
  assert.deepEqual(await rpc("mothershipCompositionConsumer/status", {}), { ready: "composition-provider-ready" });
  const boot = await graph();
  assert(boot.some(row => row.id === provider) && boot.some(row => row.id === consumer));
  console.log("PASS composed native archive re-inspected/uploaded/installed; Host consumer uses provider and both Client modules enter the startup graph.");
}
