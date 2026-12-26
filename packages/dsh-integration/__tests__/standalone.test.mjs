import { test, expect } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync, gunzipSync } from "node:zlib";
import { buildStandaloneArchive, standaloneDescriptor, verifyStandaloneArchive, projectStandaloneBrand } from "../image/standalone.mjs";

const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const bytes = Buffer.from("example fixture");
const plugins = ["z", "a"].map(name => ({ name, version:"1.0.0", bytes, sha256:hash(bytes) }));
const input = { plugins, name:"../../合同助手", version:"1.0.0", description:"example", brand:{ name:"示例" } };

test("no brand contribution is a normal default, while malformed data still warns", () => {
  expect(projectStandaloneBrand(null)).toEqual({ brand: { name: "Mothership" }, fallback: false });
  for (const invalid of [undefined, false, "", {}, { name: "" }]) {
    expect(projectStandaloneBrand(invalid)).toEqual({ brand: { name: "Mothership" }, fallback: true });
  }
});

test("archive roots distinguish non-ASCII names and same-version content and are valid Compose names", async () => {
  const temp = await mkdtemp(join(tmpdir(), "standalone-roots-"));
  const app = { ...input, name: "合同助手" };
  let index = 0;
  async function root(overrides = {}) {
    const output = join(temp, String(index++));
    await buildStandaloneArchive({ ...app, ...overrides, output });
    const tar = gunzipSync(await readFile(output));
    return tar.toString("ascii", 0, tar.indexOf("/"));
  }
  try {
    const first = await root();
    const changed = Buffer.from("changed fixture");
    const roots = [
      first, await root({ name: "周报助手" }),
      await root({ plugins: [{ ...plugins[0], bytes: changed, sha256: hash(changed) }, plugins[1]] }),
      await root({ plugins: [...plugins].reverse() }),
      await root({ brand: { name: "other" } }),
      await root({ description: "changed" }),
    ];
    expect(new Set(roots).size).toBe(roots.length);
    expect(await root({ plugins: plugins.map(p => ({ ...p, source: "local", size: bytes.length })) })).toBe(first);
    const long = await root({ name: "../__" + "A".repeat(110), version: "1.0.0-rc.1+" + "X".repeat(64) });
    for (const name of [...roots, long]) {
      expect(name).toMatch(/^[a-z0-9][a-z0-9-]*-[0-9a-f]{16}$/);
      expect(name.length).toBeLessThanOrEqual(63);
    }
    expect(await standaloneDescriptor(app.brand)).toMatchObject({ buildVersion: "3" });
  } finally { await rm(temp, { recursive: true, force: true }); }
});

test("brand projection rejects malformed fields and drops sign-in fields", async () => {
  expect(projectStandaloneBrand({ name:"品牌", loginCopy:"private" })).toEqual({brand:{ name:"品牌" },fallback:false});
  expect(projectStandaloneBrand({ name:"品牌", logo:"https://invalid" })).toEqual({brand:{name:"Mothership"},fallback:true});
  expect(await standaloneDescriptor(input.brand)).toMatchObject({formatVersion:1,dshVersion:"0.2.2-rc.5"});
});

test("only the exact deployment template and confirmed selection pass verification", async () => {
  const temp = await mkdtemp(join(tmpdir(),"standalone-test-"));
  const output = join(temp,"app.tar.gz");
  try {
    const receipt = await buildStandaloneArchive({...input,output});
    const file = await readFile(output);
    expect(receipt).toEqual({artifactSha256:hash(file),bytes:file.length});
    const seen = [];
    const verify = (file, overrides={}) => verifyStandaloneArchive({...input,
      source:new Blob([file]).stream(),inspect: async (data,i) => { expect(data).toEqual(bytes);seen.push(i); }, ...overrides });
    expect(await verify(file)).toEqual(receipt);
    expect(seen).toEqual([0,1]);
    for (const override of [{brand:{name:"other"}},{plugins:[...plugins].reverse()},{maxBundleBytes:1}]) {
      await expect(verify(file,override)).rejects.toThrow();
    }
    const unpacked = gunzipSync(file);
    expect(unpacked.includes("../../合同助手")).toBe(true);
    expect(unpacked.subarray(0,100).includes("..")).toBe(false);
    for (const offset of [0,156,unpacked.indexOf("#!/bin/sh"),unpacked.length-1]) {
      expect(offset).toBeGreaterThanOrEqual(0);
      const changed = Buffer.from(unpacked);
      changed[offset] ^= 1;
      await expect(verify(gzipSync(changed))).rejects.toThrow();
    }
    await expect(verify(Buffer.concat([file,file]))).rejects.toThrow();
    await expect(verify(file.subarray(0,-3))).rejects.toThrow();
    await expect(buildStandaloneArchive({...input,output})).rejects.toThrow();
    expect(await readFile(output)).toEqual(file);
    const path = join(temp,"snapshot");
    await writeFile(path,Buffer.alloc(bytes.length));
    await expect(buildStandaloneArchive({...input,output:path+".out",plugins:[{...plugins[0],path,bytes:undefined,size:bytes.length}]})).rejects.toThrow();
    await expect(readFile(path+".out")).rejects.toThrow();
  } finally { await rm(temp,{recursive:true,force:true}); }
});

test("same-size brand and manifest changes invalidate Docker's file sync cache reproducibly", async () => {
  const temp = await mkdtemp(join(tmpdir(), "standalone-docker-"));
  async function snapshot(file, name) {
    const output = join(temp, file);
    await buildStandaloneArchive({ ...input, output, brand: { name } });
    const tar = gunzipSync(await readFile(output));
    const stamps = {};
    for (let i = 0; i < tar.length && tar[i];) {
      const name = tar.toString("ascii", i, tar.indexOf(0, i)).split("/").slice(1).join("/");
      const size = parseInt(tar.toString("ascii", i + 124, i + 135), 8);
      stamps[name] = { size, mtime: tar.toString("ascii", i + 136, i + 147) };
      i += 512 + Math.ceil(size / 512) * 512;
    }
    return stamps;
  }
  try {
    const first = await snapshot("first", "Alpha");
    const next = await snapshot("next", "Bravo");
    expect(await snapshot("repeat", "Alpha")).toEqual(first);
    expect(next["install.sh"]).toEqual(first["install.sh"]);
    for (const path of ["config/brand.json", "manifest.json"]) {
      expect(first[path].size).toBe(next[path].size);
      expect(first[path].mtime).not.toBe(next[path].mtime);
    }
  } finally { await rm(temp, { recursive: true, force: true }); }
});

test("exported appearance boots from the local brand snapshot without the managed workbench", async () => {
  const temp = await mkdtemp(join(tmpdir(), "standalone-brand-"));
  const output = join(temp, "export.tar.gz");
  try {
    const brand = { name: "Local brand", preset: "ocean", loginCopy: "Only for managed login" };
    await buildStandaloneArchive({ ...input, output, brand });
    const files = await new Bun.Archive(await readFile(output)).files();
    const file = suffix => [...files].find(([path]) => path.endsWith("/" + suffix))[1];
    const snapshot = JSON.parse(await file("config/brand.json").text());
    expect(snapshot).toEqual({ name: brand.name, preset: brand.preset });
    const manifest = JSON.parse(await file("manifest.json").text());
    expect(manifest.plugins.map(plugin => plugin.name)).toEqual(["@mothership/dsh-appearance", "z", "a"]);
    const appearance = await new Bun.Archive(await file("plugins/mothership-appearance.tgz").arrayBuffer()).files();
    const client = await appearance.get("package/client.js").text();
    expect(client).not.toContain("/api/v1/workbench/");
    expect(client).not.toContain("mothership.orbital");
    expect(client).not.toContain("identity.welcomeBack");
    // Execute the locally built Host with only the native injection hook, no platform services.
    const host = join(temp, "host.mjs");
    await writeFile(host, await appearance.get("package/host.mjs").text());
    const injected = [];
    (await import(host)).apply({ on(event, listener) {
      expect(event).toBe("webserver/index-inject");
      listener(injected);
    } }, { brand: snapshot });
    expect(injected.find(item => item.kind === "global")).toEqual({
      kind: "global", name: "__MOTHERSHIP_APPEARANCE__", value: { brand: snapshot },
    });
    expect(injected.find(item => item.kind === "style").text).toContain("--ms-brand");
  } finally { await rm(temp, { recursive: true, force: true }); }
});
