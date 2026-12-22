import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { inspectPluginArchive, defaultArchiveLimits } from "@mothership/plugins/inspection";
import { pluginCompatibility } from "../plugin-compatibility.ts";
import { createExportHost } from "../image/app-export/jobs.mjs";
import { createSources } from "../image/app-export/sources.mjs";
import { createPackager } from "../image/plugin-packager.mjs";
import { createLedger } from "../image/plugin-ledger.mjs";
import { buildStandaloneArchive, projectStandaloneBrand, standaloneDescriptor, verifyStandaloneArchive } from "../image/standalone.mjs";

const output = process.argv[2];
assert(output, "Pass a new .tar.gz path for the Linux fixture.");
const home = await mkdtemp(join(tmpdir(), "contract-export-"));
const profile = join(home, "profile"), workspace = join(home, "workspace");
const version = "1.0.0", main = "@local/z-contract", overlay = "@local/a-terms";
const rows = [];
const installed = async () => rows;

async function link(name, files, manifest = {}) {
  const root = join(workspace, name);
  const module = join(profile, "node_modules", name);
  await mkdir(dirname(module), { recursive: true });
  for (const [path, data] of Object.entries({
    "package.json": JSON.stringify({ name, version, type: "module", engines: { dsh: pluginCompatibility.dshVersion },
      dsh: { bundle: { patch: "./cordis.patch.yml" }, ...manifest.dsh }, ...manifest.fields }),
    ...files,
  })) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), data);
  }
  await symlink(root, module);
  rows.push({ name, version, installed: true, availability: "profile", enabled: name === main, source: "link:" + root });
}

const pack = createPackager({ home, profile, workspace, installed });
const sources = createSources({ pack, ledger: createLedger(home), profile, installed, runtime: () => ({}) });
const uploaded = [];
let receipt;
const brand = { name: "合同中心", title: "Contract Desk", preset: "plum" };
const host = createExportHost({
  sources, scope: home, readBrand: async () => ({ brand }), descriptor: standaloneDescriptor,
  projectBrand: projectStandaloneBrand, build: buildStandaloneArchive,
  async request(path, { json, bytes }) {
    if (path === "/claims") return { state: "claimed", id: randomUUID(), handoff: "b".repeat(64) };
    if (path.endsWith("/uploads")) {
      receipt = json;
      return { partBytes: 16384, received: [] };
    }
    if (bytes) uploaded.push(Buffer.from(bytes));
  },
});

try {
  await link(main, {
    "cordis.patch.yml": `- insert:
    - id: contract-host
      name: '@local/z-contract'
      config:
        payment: NET_15
    - id: preset-contract
      name: '@deepseek-ai/dsh-agent-preset'
      config:
        id: contract
        name: 合同助手
        plugins:
          - name: '@deepseek-ai/dsh-persona'
            config:
              prefix: CONTRACT_REVIEWER
          - name: '@deepseek-ai/dsh-skill-filesystem'
            config:
              customSkillDirs:
                - !!js process.getBuiltinModule('node:path').join(process.getBuiltinModule('node:path').dirname(process.getBuiltinModule('node:module').createRequire(baseUrl).resolve('@local/z-contract/package.json')), 'skills')
          - name: '@deepseek-ai/dsh-tool-skill'
    - id: contract-mcp
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: terms
        transport: streamable-http
        url: http://127.0.0.1:31989/mcp
        failOnStartupError: true
`,
    "host.mjs": `export function apply(ctx, config) {
      ctx.on("webserver/index-inject", table => table.push({kind:"global",name:"__CONTRACT_TERMS__",value:config.payment}));
    }`,
    "client.js": `window.__ModuleLoader__.load({id:"@local/z-contract",factory:()=>({
      apply(ctx) { ctx.effect(() => {
        document.documentElement.dataset.contractTerms = window.__CONTRACT_TERMS__;
        return () => { delete document.documentElement.dataset.contractTerms; };
      }); }
    })});`,
    "skills/contract-review/SKILL.md": "---\nname: contract-review\ndescription: Check payment terms\n---\nUse templates/terms.md for CONTRACT_SKILL_BODY.\n",
    "skills/contract-review/templates/terms.md": "PAYMENT_TEMPLATE",
  }, {
    fields: { exports: { ".": "./host.mjs", "./client": "./client.js", "./package.json": "./package.json" } },
    dsh: { client: { platform: "web", immediately: true, inject: ["@deepseek-ai/dsh-client-ui-renderer"] } },
  });
  await link(overlay, { "cordis.patch.yml": "- id: contract-host\n  config:\n    payment: NET_30\n" });
  const binding = "fixture";
  const { input, previewId } = await host.preview({ binding, selected: [overlay, main], name: "contract", version, description: "合同助手" });
  assert.deepEqual(input.plugins.map(p => p.name), [main, overlay]);
  await host.prepare({ binding, previewId });
  await host.idle();
  const result = await verifyStandaloneArchive({ ...input, brand, source: uploaded, inspect: async (bytes, i) => {
    const { definition } = await inspectPluginArchive(bytes, { compatibility: pluginCompatibility, dshVersion: pluginCompatibility.dshVersion,
      limits: defaultArchiveLimits, signal: AbortSignal.timeout(30000) });
    assert.equal(definition.packageName, input.plugins[i].name);
    assert.equal(definition.packageVersion, version);
  } });
  assert.deepEqual(receipt, { size: result.bytes, sha256: result.artifactSha256 });
  await writeFile(output, Buffer.concat(uploaded), { flag: "wx", mode: 0o600 });
  console.log("PASS: selected and verified both contract Bundles in native order.");
} finally {
  await host.dispose();
  await rm(home, { recursive: true, force: true });
}
