import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sample from "./catalog-fixture.json" with { type: "json" };
import { checkCatalog, implementation, localInjection, lockedDependencies, checkServerCatalog, resolveTarget, serverTarget, targetDigest } from "../build.mjs";
import { discardManagedOverlay, prepareManagedOverlay } from "../image/managed-overlay.mjs";
import injection from "../image/injection.json" with { type: "json" };

const base = resolveTarget("");
const read = path => readFileSync(path, "utf8");
const fixture = () => mkdtempSync(join(tmpdir(), "dsh-target-"));
const drop = directory => rmSync(directory, { recursive: true, force: true });

test("a clean target binds both dependency trees without a generated catalog", () => {
  for (const type of ["launcher", "standalone"])
    expect(lockedDependencies(base, type).dependencies["@deepseek-ai/dsh"]).toBe(base.version);
  expect(() => resolveTarget("../" + base.version)).toThrow();
  expect(() => resolveTarget("latest")).toThrow();
  const directory = fixture();
  try {
    for (const name of ["config.json", "standalone-lock.json", "launcher-lock.json"])
      writeFileSync(join(directory, name), read(join(base.directory, name)));
    const candidate = { ...base, directory };
    expect(targetDigest(candidate)).toBe(targetDigest(base));
    writeFileSync(join(directory, "config.json"), "{}");
    expect(targetDigest(candidate)).not.toBe(targetDigest(base));
    expect(() => lockedDependencies({ ...candidate, version: "99.0.0" }, "launcher")).toThrow();
  } finally { drop(directory); }
});

test("server exports bind the full native catalog to one target and architecture", () => {
  const directory = fixture();
  const file = join(directory, "generated.json");
  try {
    const record = join(directory, "dsh-target.json");
    const records = [];
    for (const arch of ["arm64", "x64"]) {
      const name = "@img/sharp-linux-" + arch;
      const raw = JSON.parse(JSON.stringify(sample).replaceAll("linux-x64", "linux-" + arch));
      writeFileSync(file, JSON.stringify(raw));
      records.push(serverTarget(base, file));
      const observed = checkCatalog(base, file);
      expect(observed.hostPeers[name]).toBe("0.35.5");
      expect(observed.hostEntries[0].names).toContain(name + "/sharp.node");
      expect(() => checkServerCatalog(base, file)).toThrow();
      writeFileSync(record, JSON.stringify(records.at(-1)));
      expect(checkServerCatalog(base, file)).toEqual(records.at(-1));
    }
    for (const change of [{ digest: "invalid" }, { version: "0.0.1" }, { catalogDigest: undefined }]) {
      writeFileSync(record, JSON.stringify({ ...records.at(-1), ...change }));
      expect(() => checkServerCatalog(base, file)).toThrow();
    }
    expect(records[0].digest).toBe(records[1].digest);
    expect(records[0].catalogDigest).not.toBe(records[1].catalogDigest);
    for (const change of [{ nodeVersion: "v0.0.0" }, { dshVersion: "1.0.0" }, { profile: "cli" },
      { hostPeers: {} }, { hostEntries: [] }, { clientSeeds: [] }, { profileRows: [{}] },
      { clientGraph: ["@deepseek-ai/dsh-client-ui-conversation"] }]) {
      writeFileSync(file, JSON.stringify({ ...sample, ...change }));
      expect(() => checkCatalog(base, file)).toThrow();
    }
  } finally { drop(directory); }
});

test("deleting a shared target leaves retained and rewritten entries independently buildable", async () => {
  const root = fixture();
  try {
    for (const [version, entry] of [["1.0.0", "shared"], ["2.0.0", "shared"], ["9.0.0", "rewrite"]]) {
      mkdirSync(join(root, version));
      writeFileSync(join(root, version, "config.json"), JSON.stringify({
        ...JSON.parse(read(join(base.directory, "config.json"))), entry: entry + ".mjs",
      }));
      writeFileSync(join(root, entry + ".mjs"), 'export function buildManagedClients() {}\nexport function buildManagedDirectory() { return "' + entry + '"; }');
    }
    writeFileSync(join(root, "default"), "9.0.0");
    drop(join(root, "2.0.0"));
    expect(() => resolveTarget("2.0.0", root)).toThrow();
    for (const [request, expected] of [["", "rewrite"], ["1.0.0", "shared"]])
      expect((await implementation(resolveTarget(request, root), root)).buildManagedDirectory()).toBe(expected);
    drop(join(root, "shared.mjs"));
    // Use an uncached entry name to simulate a missing file in a clean checkout.
    const target = resolveTarget("1.0.0", root);
    await expect(implementation({ ...target, entry: "missing.mjs" }, root)).rejects.toThrow();
    writeFileSync(join(root, "default"), "2.0.0");
    expect(() => resolveTarget("1.0.0", root)).toThrow();
  } finally { drop(root); }
});

// Independent pre-refactor behavior. A matching count cannot hide a missing, duplicated or reordered Host.
const appearanceRows = ["mothership-appearance", "mothership-workbench"];
const resourceRows = ["mothership-managed-resources", "mothership-resource-viewer", "mothership-plugin-market", "mothership-app-export"];
const disabled = ["ui-settings-account", "ui-account-notifications"].map(id => ({ id, disabled: true }));

test("cloud overlays preserve legacy and release manifests, conditional order, markers and credential isolation", async () => {
  const legacy = { entries: injection.entries.map(({ id, path, when, config }) => ({ id, path, when, config })),
    disabledNativeIds: injection.disabledNativeIds };
  for (const manifest of [undefined, legacy]) for (const appearance of [false, true]) for (const resources of [false, true]) {
    const result = await prepareManagedOverlay({ appearance, manifest, ...(resources && { origin: "https://private.invalid", credential: "secret-token" }) });
    try {
      const raw = read(result.overlay);
      expect(raw).not.toContain("secret-token");
      expect(raw).not.toContain("private.invalid");
      const [{ insert }, ...tail] = JSON.parse(raw);
      expect(insert.map(row => row.id)).toEqual([...(appearance ? appearanceRows : []), ...(resources ? resourceRows : [])]);
      expect(tail).toEqual(disabled);
      expect(result.markers).toEqual([...(appearance ? ["__MOTHERSHIP_APPEARANCE__", "__MOTHERSHIP_WORKBENCH__"] : []),
        ...(resources ? ["@mothership/dsh-app-export"] : [])]);
      if (appearance) expect(insert[1].config).toEqual({});
      if (resources) expect(insert.find(row => row.id === resourceRows[0]).config).toEqual({ root: result.root });
    } finally { await discardManagedOverlay(result.root); }
  }
  for (const options of [{ credential: "secret" }, { origin: "https://private.invalid" }])
    await expect(prepareManagedOverlay(options)).rejects.toThrow("Incomplete");
});

test("local packages include only installed Hosts and retain their own order", () => {
  const root = fixture();
  try {
    expect(localInjection(root, base).entries).toEqual([]);
    for (const row of injection.entries) {
      mkdirSync(join(root, row.path, ".."), { recursive: true });
      writeFileSync(join(root, row.path), "");
    }
    const local = localInjection(root, base);
    expect(local.entries.map(row => row.id)).toEqual([...appearanceRows, resourceRows[0], resourceRows[1], resourceRows[3], resourceRows[2]]);
    expect(local.disabledNativeIds).toEqual(disabled.map(row => row.id));
  } finally { drop(root); }
});

test("stack pins new deployments, adopts only known legacy images and never switches a retained target", () => {
  const root = fixture();
  const versions = join(root, "packages/dsh-integration/versions");
  const pin = join(root, "deployment.dsh-version");
  const mark = join(root, "deployment.dsh-new");
  const settings = join(root, "deployment");
  mkdirSync(join(root, "scripts"));
  const script = read(join(import.meta.dir, "../../../scripts/stack"));
  const helpers = read(join(import.meta.dir, "../../../scripts/dsh-target"));
  const run = (version = "", installed = "") => {
    const command = script.slice(0, script.indexOf("compose()")) + helpers + `
docker() { test -n "$installed" && printf '%s' "$installed"; }
select_dsh_target
pin_dsh_target
echo "$DSH_VERSION"`;
    const result = Bun.spawnSync(["sh", "-c", command, "scripts/stack", "up"], { cwd: root,
      env: { PATH: process.env.PATH, STACK_ENV: settings, DSH_VERSION: version, installed } });
    return (result.exitCode ? result.stderr : result.stdout).toString().trim();
  };
  try {
    for (const version of ["1.0.0", "7.0.0"]) {
      const dir = join(versions, version);
      mkdirSync(dir, { recursive: true });
      for (const name of ["config.json", "standalone-lock.json", "launcher-lock.json"])
        writeFileSync(join(dir, name), "{}");
    }
    writeFileSync(join(versions, "default"), "1.0.0");
    writeFileSync(settings, "DSH_IMAGE='original'\n");
    writeFileSync(mark, "");
    expect(run()).toBe("1.0.0");
    writeFileSync(join(versions, "default"), "7.0.0");
    expect(run()).toBe("1.0.0");
    expect(run("7.0.0")).toContain("STACK_DSH_VERSION_CONFLICT");
    expect(read(pin)).toBe("1.0.0\n");
    drop(pin);
    expect(run()).toContain("STACK_DSH_UNKNOWN");
    expect(run("", "1.0.0")).toBe("1.0.0");
    drop(pin);
    writeFileSync(mark, "");
    expect(run("1.0.0")).toBe("1.0.0");
    drop(join(versions, "1.0.0"));
    expect(run()).toContain("STACK_DSH_UNSUPPORTED");
    expect(read(pin)).toBe("1.0.0\n");
    writeFileSync(settings, "DSH_VERSION=bad\n");
    expect(run()).toContain("STACK_DSH_VERSION_INVALID");
    writeFileSync(join(versions, "default"), "2.0.0");
    expect(run()).toContain("STACK_DSH_UNSUPPORTED");
  } finally { drop(root); }
});
