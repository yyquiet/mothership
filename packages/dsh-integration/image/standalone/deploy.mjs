import { spawn, execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdir, readFile, realpath, rename, rm, statfs, writeFile } from "node:fs/promises";
import { networkInterfaces } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";

process.umask(0o077);
const command = process.argv[2];
const root = process.cwd();
const data = resolve("data");
const home = join(data, "home");
const runtime = resolve("runtime");
const urlFile = join(data, "launch.url");
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const exists = async path => lstat(path).catch(error => {
  if (error.code !== "ENOENT") throw error;
});
const read = async path => JSON.parse(await readFile(path, "utf8"));
const check = ok => { if (!ok) throw Error(); };
let failure = "[APP_EXPORT_INTEGRITY_FAILED] Check the platform, template and package checksums.";
let manifest, identity;

async function verify() {
  check(process.platform === "linux" && ["x64", "arm64"].includes(process.arch) && process.getuid() !== 0);
  const file = async (path, max) => {
    const s = await lstat(path);
    check(s.isFile() && s.nlink === 1 && s.size <= max && await realpath(path) === resolve(path));
    return readFile(path);
  };
  const metadata = await file("manifest.json", 128 * 1024);
  manifest = JSON.parse(metadata);
  identity = digest(metadata);
  check(manifest.formatVersion === 1 && manifest.templateVersion === "1.0.2" && manifest.nodeVersion === process.versions.node &&
    manifest.nodeVersion === "@NODE_VERSION@" && manifest.pnpmVersion === "@PNPM_VERSION@" && manifest.dshVersion === "@DSH_VERSION@");
  const template = {};
  for (const name of ["README.md", "README.en.md", "Dockerfile", ".dockerignore", "compose.yaml", ".env.example",
    "install.sh", "start.sh", "deploy.mjs", "package.json", "package-lock.json", "config/standalone.patch.yml"]) {
    template[name] = (await file(name, 1024 ** 2)).toString();
  }
  check(digest(JSON.stringify(template, null, 2) + "\n") === manifest.templateSha256);
  check(digest(template["config/standalone.patch.yml"]) === manifest.patchSha256);
  check(digest(await file("config/brand.json", 256 * 1024)) === manifest.brandSha256);
  check(Array.isArray(manifest.plugins) && manifest.plugins.length > 1 && manifest.plugins.length <= 51);
  let size = 0;
  const names = new Set();
  for (const [i, plugin] of manifest.plugins.entries()) {
    check(plugin.path === (i === 0 ? "plugins/mothership-appearance.tgz" : "plugins/bundle-" + String(i).padStart(3, "0") + ".tgz"));
    if (!i) check(plugin.name === "@mothership/dsh-appearance" && plugin.sha256 === manifest.appearanceSha256);
    check(/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i.test(plugin.name) && !names.has(plugin.name));
    names.add(plugin.name);
    const stat = await lstat(plugin.path);
    size += stat.size;
    check(size <= 600 * 1024 ** 2 && stat.isFile() && stat.nlink === 1 && stat.size === plugin.bytes &&
      await realpath(plugin.path) === resolve(plugin.path));
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(plugin.path)) hash.update(chunk);
    check(hash.digest("hex") === plugin.sha256);
  }
}

async function ensureDirectory(path) {
  await mkdir(path, { recursive: true, mode: 0o700 });
  check((await lstat(path)).isDirectory() && await realpath(path) === path);
}

async function space(path, min) {
  const { bavail, bsize } = await statfs(path);
  check(bavail * bsize >= min);
}

async function ensureRuntime() {
  failure = "[DSH_RUNTIME_INSTALL_FAILED] Check Node, npm, free space and registry access.";
  if (!await exists(runtime)) {
    check(command !== "start");
    await space(root, 2 * 1024 ** 3);
    const stage = runtime + ".next";
    await rm(stage, { recursive: true, force: true });
    await ensureDirectory(stage);
    for (const file of ["package.json", "package-lock.json"]) await writeFile(join(stage,file), await readFile(file));
    execFileSync("npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund", "--fetch-timeout=60000"], { cwd: stage, stdio: "ignore" });
    await rename(stage, runtime);
  }
  check((await lstat(runtime)).isDirectory());
  check((await read(join(runtime, "node_modules/@deepseek-ai/dsh/package.json"))).version === manifest.dshVersion);
  check((await read(join(runtime, "node_modules/pnpm/package.json"))).version === manifest.pnpmVersion);
}

const dsh = join(runtime, "node_modules/.bin/dsh");
const workspace = join(data, "workspace");
const env = dir => ({
  PATH: join(runtime,"node_modules/.bin") + ":" + process.env.PATH, HOME: dir,
  DSH_HOME: dir, DSH_AGENTS_HOME: join(data, "agents"),
  LANG: process.env.LANG ?? "C.UTF-8", npm_config_ignore_scripts: "true",
});

async function profile(dir, initial) {
  const path = join(dir, "profiles/web");
  const pkg = await read(join(path, "package.json"));
  const bundles = ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app"];
  for (const plugin of manifest.plugins) {
    const actual = await read(join(path, "node_modules", plugin.name, "package.json"));
    check(pkg.dependencies[plugin.name] === "file:" + resolve(plugin.path));
    check(actual.name === plugin.name && actual.version === plugin.version && actual.dsh?.bundle?.patch);
    bundles.push(plugin.name);
  }
  if (initial) check(JSON.stringify(pkg.dsh.profile.bundles) === JSON.stringify(bundles));
}

async function install() {
  failure = "[DSH_PROFILE_INSTALL_FAILED] Check storage, package compatibility and data ownership. Retry with the same package.";
  await ensureDirectory(data);
  await ensureDirectory(workspace);
  await ensureDirectory(join(data,"agents"));
  if (await exists(home)) {
    check((await lstat(home)).isDirectory() && await readFile(join(home, ".application"), "utf8") === identity);
    await profile(home, false);
    return;
  }
  check(command !== "start");
  await space(data, 512 * 1024 ** 2);
  const stage = join(data, ".candidate");
  await rm(stage, { recursive: true, force: true });
  await ensureDirectory(stage);
  const run = args => execFileSync(dsh, args, { cwd: workspace, env: env(stage), stdio: "ignore", timeout: 180000 });
  // Let DSH initialize and reconcile the profile. Single additions preserve override order across pnpm sorts.
  run(["web", "--dump-config"]);
  for (const plugin of manifest.plugins) {
    run(["plugin", "--profile", "web", "add", "--offline", "--ignore-scripts", resolve(plugin.path)]);
  }
  await profile(stage, true);
  run(["web", "--patch", resolve("config/standalone.patch.yml"), "--dump-config"]);
  await writeFile(join(stage, ".application"), identity);
  await rename(stage, home);
}

// Authenticate against the actual listener, keeping all bearer material out of stdout, stderr and process arguments.
async function ready(origin, token) {
  const signal = AbortSignal.timeout(15000);
  const response = await fetch(origin + "/?token=" + encodeURIComponent(token), { redirect: "manual", signal });
  const cookie = response.headers.getSetCookie().map(value => value.split(";")[0]).join("; ");
  await response.body?.cancel();
  check(response.status === 303 && cookie.startsWith("dsh-auth-"));
  const page = await fetch(origin, { headers: { cookie }, redirect: "error", signal });
  const html = await page.text();
  check(page.ok && html.includes("__MOTHERSHIP_APPEARANCE__") && html.includes("@mothership/dsh-appearance"));
  async function rpc(method) {
    const rpcId = randomUUID();
    const response = await fetch(origin + "/api/" + method, {
      method: "POST", signal, redirect: "error", headers: { cookie, origin, "Content-Type": "application/json" },
      body: JSON.stringify({ type: "client-request", rpcId, method, payload: { args: {} } }),
    });
    const envelope = await response.json();
    check(response.ok && envelope.rpcId === rpcId && envelope.result.ok);
    return envelope.result.value;
  }
  const bundles = await rpc("pluginManager/listBundles");
  const { entries } = await rpc("pluginInventory/list");
  for (const plugin of manifest.plugins) {
    const entry = bundles.find(row => row.name === plugin.name);
    check(entry?.installed && !entry.error && entry.version === plugin.version);
    if (!entry.enabled) {
      console.error("[DSH_BUNDLE_DISABLED] A delivered Bundle is disabled in this profile.");
      continue;
    }
    // Disabled rows are valid defaults. A live row may also be replaced by a later patch.
    for (const row of entry.rows) {
      const live = entries.find(item => item.entryId === row.entryId);
      if (live?.enabled && live.fiberPhase !== "active") {
        console.error("[DSH_PLUGIN_INACTIVE] An enabled plugin did not activate. Check its dependencies in Settings.");
      }
    }
  }
}

async function start() {
  failure = "[DSH_START_FAILED] Check the port, native Web configuration and plugin activation.";
  const port = Number(process.env.DSH_PORT || "3080");
  check(Number.isInteger(port) && port >= 1024 && port <= 65535);
  const container = command === "container";
  const host = container ? Object.values(networkInterfaces()).flat().find(ip => ip.family === "IPv4" && !ip.internal)?.address : "127.0.0.1";
  check(host);
  const origin = "http://" + host + ":" + (container ? 3080 : port);
  const local = "http://127.0.0.1:" + port;
  const publicUrl = process.env.DSH_PUBLIC_URL ? new URL(process.env.DSH_PUBLIC_URL) : new URL(local);
  check(publicUrl.href === publicUrl.origin + "/" && (publicUrl.origin === local || publicUrl.protocol === "https:"));
  const patch = join(data, "brand.patch.json");
  await rm(patch, { force: true });
  await writeFile(patch, JSON.stringify([{ id: "mothership-appearance", config: {brand: await read("config/brand.json")} }]), { flag:"wx" });
  await rm(urlFile, { force:true });
  // DSH's first Linux session lock reads glibc from a Node report. Synchronous reverse DNS can stall all Web requests.
  const child = spawn(process.execPath, ["--report-exclude-network", dsh, "web",
    "--patch", resolve("config/standalone.patch.yml"), "--patch", patch, "--no-open",
    "--host", host, "--port", String(container ? 3080 : port), "--public-url", publicUrl.origin, "--trusted-host", publicUrl.host],
    { cwd: workspace, env: env(home), stdio: ["ignore", "pipe", "ignore"] });
  const exited = new Promise(resolve => child.once("error", () => resolve(1)).once("exit", code => resolve(code ?? 1)));
  const stop = () => child.kill("SIGTERM");
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  const timer = setTimeout(stop, 90000);
  try {
    const announced = new Promise(resolve => {
      createInterface({input: child.stdout}).on("line", line => {
        if (line.startsWith("dsh web: http")) resolve(line.slice(9));
      });
    });
    const url = new URL(await Promise.race([announced, exited]));
    const token = url.searchParams.get("token");
    check(url.origin === publicUrl.origin && token);
    await ready(origin, token);
    await writeFile(urlFile, url.href + "\n", {flag:"wx", mode:0o600});
    clearTimeout(timer);
    console.log("Native Web and Bundle inventory ready. Read data/launch.url privately. Verify model, MCP and tools separately.");
    check(await exited === 0);
  } finally {
    clearTimeout(timer);
    stop();
    await rm(urlFile,{force:true});
  }
}

try {
  await verify();
  await ensureRuntime();
  if (command !== "runtime") await install();
  if (command === "start" || command === "container") await start();
} catch {
  console.error(failure);
  process.exitCode = 1;
}
