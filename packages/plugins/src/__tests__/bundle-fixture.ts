import { gzipSync } from "node:zlib";
import { buffer } from "node:stream/consumers";
import { pack, type Header } from "tar-stream";

export const name = "@example/workbench-notes";
export const dshVersion = "0.2.2-rc.5";
export const options = {
  dshVersion,
  compatibility: {
    dshVersion,
    hostPeers: { "@deepseek-ai/cordis": "4.1.0", "@deepseek-ai/dsh-sdk-app": dshVersion },
    hostImports: ["@deepseek-ai/cordis", "@deepseek-ai/dsh-sdk-app"],
    hostRequires: ["@deepseek-ai/cordis", "@deepseek-ai/dsh-sdk-app"],
    clientBootstrap: ["@deepseek-ai/dsh-client-modules"],
    clientGraph: ["@deepseek-ai/dsh-client-ui-renderer", "@deepseek-ai/dsh-client-ui-conversation"],
    clientSeeds: ["react", "react/jsx-runtime"],
    nodeBuiltins: ["fs", "node:fs"],
    profileRows: [
      { id: "example-group", name: "cordis:group", group: true, enabled: true },
      { id: "example-setting", name: "notes-settings", enabled: true },
    ],
    patchModules: ["@deepseek-ai/dsh-mcp-client"],
    reservedRows: ["plugin-manager", "mothership-managed-resources"],
    reservedPackages: ["@mothership/dsh-resources", "@deepseek-ai/cordis"],
  },
};
export const defaults = {
  name,
  version: "1.2.0",
  description: "Workspace notes",
  type: "module",
  engines: { dsh: dshVersion },
  exports: { ".": "./dist/host.mjs", "./client": "./dist/client.js" },
  dsh: {
    bundle: { patch: "./cordis.patch.yml" },
    client: { platform: "web", inject: ["@deepseek-ai/dsh-client-ui-renderer"] },
  },
};
type Entry = { name: string; body?: string; type?: Header["type"]; linkname?: string };

/** Constructs a real npm-style gzip/tar without creating any paths on the host. */
export async function pluginBundle(
  input: {
    manifest?: Record<string, unknown>;
    omit?: string[];
    files?: Record<string, string>;
    entries?: Entry[];
    patch?: string;
  } = {},
) {
  const archive = pack();
  const output = buffer(archive);
  const files: Record<string, string> = {
    "package.json": JSON.stringify({ ...defaults, ...input.manifest }),
    "cordis.patch.yml": input.patch ?? JSON.stringify([{ insert: [{ id: "notes", name }] }]),
    "dist/host.mjs": "export function apply(ctx) { return ctx; }",
    "dist/client.js":
      'window.__ModuleLoader__.load({ id: "@example/workbench-notes", factory(require) { const React = require("react"); return { apply() {} }; } });',
    ...input.files,
  };
  for (const [path, contents] of Object.entries(files)) {
    if (!input.omit?.includes(path)) archive.entry({ name: "package/" + path }, contents);
  }
  for (const { body = "", ...header } of input.entries ?? []) archive.entry(header, body);
  archive.finalize();
  return gzipSync(await output);
}
