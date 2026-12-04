import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

export const bundleName = "@mothership/dsh-plugin-manager-probe";
export const bundleVersion = "1.0.0";
export const probeRemote = "mothershipPluginManagerProbe/status";

const host = `import { contribution } from "mothership-bundled-probe-marker";
import { apply as sdkApply } from "@deepseek-ai/dsh-sdk-app";
import { Context } from "@deepseek-ai/cordis";
import { TypertRemoteService } from "@deepseek-ai/dsh-typert-protocol";

const service = "mothershipPluginManagerProbe";

class ProbeService extends TypertRemoteService {
  constructor(ctx) {
    super(ctx, service);
  }

  status() {
    return { contribution: contribution(), sharedSdk: typeof sdkApply === "function", sharedCordis: this.ctx instanceof Context };
  }
}

export const inject = ["typert"];
export function apply(ctx) {
  ctx.plugin(ProbeService);
  ctx.effect(() => ctx.typert.register({
    package: ${JSON.stringify(bundleName)},
    face: "host",
    schemas: [],
    model: { services: [], events: [], objects: [] },
    invocations: [{
      id: ${JSON.stringify(`${bundleName}#${probeRemote}`)},
      service,
      namespace: service,
      method: "status",
      invocation: { kind: "direct" },
      parameters: [],
      result: { mode: "src-json" },
    }],
  }));
}
`;

const client = `window.__ModuleLoader__.load({
  id: ${JSON.stringify(bundleName)},
  factory(require) {
    const { createElement } = require("react");
    return {
      inject: ["slots"],
      apply(ctx) {
        void require.async("./client.notes.js").then(({ panel }) => { document.documentElement.dataset.mothershipNativeProbe = panel().props.children; });
        const name = ${JSON.stringify(bundleName)};
        ctx.slots.inject("plugins.tab", () => ctx.slots.register({
          name: "plugins.tab", id: name, label: () => "Mothership probe tab",
        }, () => createElement("p", null, "Mothership probe tab body")));
        ctx.slots.inject("plugins.detail.actions", () => ctx.slots.register({
          name: "plugins.detail.actions", id: name,
        }, ({ subject }) => subject.kind === "bundle" && subject.pkg.name === name
          ? createElement("button", { type: "button" }, "Mothership probe action") : null));
      },
    };
  },
});
`;

/** Pack a prebuilt Host and Client, optionally adding a marker script to test build blocking. */
export async function packBundle(directory, postinstallMarker) {
  const root = join(directory, "package");
  await mkdir(root, { recursive: true });
  await writeFile(join(root, "package.json"), JSON.stringify({
    name: bundleName,
    version: bundleVersion,
    type: "module",
    ...(postinstallMarker ? { scripts: { postinstall: "node ./postinstall.cjs" } } : {}),
    exports: { ".": "./host.mjs", "./client": "./client.js", "./package.json": "./package.json" },
    engines: { dsh: "0.2.2-rc.5" },
    dependencies: { "mothership-bundled-probe-marker": "1.0.0" },
    bundledDependencies: ["mothership-bundled-probe-marker"],
    peerDependencies: { "@deepseek-ai/dsh-sdk-app": "0.2.2-rc.5", "@deepseek-ai/cordis": "~4.1.0", "@deepseek-ai/dsh-typert-protocol": "0.2.2-rc.5" },
    dsh: {
      bundle: { patch: "./cordis.patch.yml" },
      client: { platform: "web", immediately: true, inject: ["@deepseek-ai/dsh-client-ui-renderer", "@deepseek-ai/dsh-client-ui-conversation"] },
    },
  }));
  await writeFile(join(root, "cordis.patch.yml"), JSON.stringify([{ insert: [{ id: bundleName, name: bundleName }] }]));
  await writeFile(join(root, "host.mjs"), host);
  await writeFile(join(root, "client.js"), client);
  const panel = await readFile(new URL("./plugin-probe-panel.cjs",import.meta.url),"utf8");
  await writeFile(join(root,"client.notes.js"), 'window.__ModuleLoader__.load({id:'+JSON.stringify(bundleName)+',chunk:"client.notes.js",factory(require){const module={exports:{}};'+panel+';return module.exports;}})');
  if (postinstallMarker) {
    await writeFile(join(root, "postinstall.cjs"), `require("node:fs").writeFileSync(${JSON.stringify(postinstallMarker)}, "ran");\n`);
  }
  // The Host RPC must actually execute code from this bundled dependency on the isolated network.
  const marker = join(root, "node_modules", "mothership-bundled-probe-marker");
  await mkdir(marker, { recursive: true });
  await writeFile(join(marker, "package.json"), JSON.stringify({
    name: "mothership-bundled-probe-marker", version: "1.0.0", type: "module", exports: "./index.js",
  }));
  await writeFile(join(marker, "index.js"), 'export const contribution = () => "mothership-plugin-manager-probe";');
  const archive = join(directory, "fixture.tgz");
  execFileSync("tar", ["-czf", archive, "-C", directory, "package"], { env: { ...process.env, COPYFILE_DISABLE: "1" } });
  return archive;
}
