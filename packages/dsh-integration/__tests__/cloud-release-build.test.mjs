import { expect, test } from "bun:test";
import { resolveTarget, serverTarget } from "../build.mjs";
import { standaloneDescriptor } from "../image/standalone.mjs";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import zh from "../image/locales/zh.json" with { type: "json" };
import en from "../image/locales/en.json" with { type: "json" };

// Execute the actual ModuleLoader registration, not a text search in esbuild output.
function checkAppearance(contents) {
  const window = new EventTarget();
  let client, renderTitle, renderWelcome, welcome, active = 0;
  const disposers = [];
  const nodes = new Set();
  const attributes = new Map();
  const document = {
    head: { append: node => nodes.add(node), querySelectorAll: () => [] },
    title: "Session — DeepSeek Harness",
    createElement: () => ({ dataset: {}, remove() { nodes.delete(this); } }),
    documentElement: {
      getAttribute: key => attributes.get(key) ?? null,
      setAttribute: (key, value) => attributes.set(key, value),
      removeAttribute: key => attributes.delete(key),
    },
  };
  const globals = { document, window };
  window.__MOTHERSHIP_APPEARANCE__ = { brand: { name: "Local" } };
  const react = {
    useEffect: start => start(),
    useSyncExternalStore: (_, snapshot) => snapshot(),
    createElement: (type, props, ...children) => ({ type, props, children }),
  };
  window.__ModuleLoader__ = { load(entry) { client = entry.factory(() => react); } };
  new Function("window", "globalThis", "document", contents)(window, globals, document);
  client.apply({
    slots: {
      inject(name, start) { if (["shell.overlay", "conversation.hero.brand.mark"].includes(name)) start(); },
      register({ name, locale }, component) {
        if (name === "shell.overlay") renderTitle = component;
        else renderWelcome = language => component({ t: key => welcome[locale][language][key] });
      },
    },
    locale: {
      register(namespace, packs) {
        welcome = { [namespace]: packs };
        return () => { welcome = undefined; };
      },
    },
    theme: { overrideTokens() { active++; return () => { active--; }; } },
    effect: start => { disposers.push(start()); },
  });
  expect(renderWelcome("zh").children).toContain("把航向交给想象");
  expect(renderWelcome("en").children).toContain("Let imagination chart the course.");
  const render = (title, activePanelId = null) => renderTitle({
    usePanelInfo: select => select({ activePanelId }),
    useSessions: select => select({ byId: {
      hidden: { title: "Background", retainedBy: {} },
      current: { title, retainedBy: { mainView: 1 } },
    } }),
  });
  render("Session");
  expect(document.title).toBe("Session — Local");
  window.dispatchEvent(new CustomEvent("mothership:presentation", { detail: {
    brand: { name: "Online", title: "Dashboard" }, name: "Operator", device: "PC",
  } }));
  expect(document.title).toBe("Session — Dashboard(Operator@PC)");
  window.dispatchEvent(new Event("mothership:presentation"));
  expect(document.title).toBe("Session — Local");
  document.title = "Renamed — DeepSeek Harness";
  render("Renamed");
  expect(document.title).toBe("Renamed — Local");
  document.title = "DeepSeek Harness";
  render("Renamed", "settings");
  expect(document.title).toBe("Local");
  document.title = "DS Bot";
  window.dispatchEvent(new Event("mothership:presentation"));
  expect(document.title).toBe("DS Bot");
  expect(active).toBe(1);
  for (const dispose of disposers.reverse()) dispose();
  expect(welcome).toBeUndefined();
  window.dispatchEvent(new Event("mothership:presentation"));
  expect(document.title).toBe("DS Bot");
  expect([active, nodes.size, attributes.size]).toEqual([0, 0, 0]);
}

function checkClient(name, contents) {
  let entry, registered, dispose;
  const window = { __ModuleLoader__: { load(value) { entry = value; } } };
  new Function("window", contents)(window);
  expect(entry.id).toBe("@mothership/dsh-" + name);
  const client = entry.factory(id => {
    if (id !== "react") throw Error("Unexpected client dependency " + id);
    return {};
  });
  if (name === "appearance") {
    expect(contents).not.toContain("fetch(");
    expect(contents).not.toContain("/api/");
    expect(client.inject).toEqual(["slots", "theme", "locale"]);
    checkAppearance(contents);
    return;
  }
  client.apply({
    locale: {
      register(namespace, packs) {
        expect(namespace).toBe("mothership." + name);
        registered = packs;
        return () => { registered = null; };
      },
      bind: () => key => registered.en[key],
    },
    // The first effect owns the locale. DOM, transport and subscriptions are outside this loader probe.
    effect(fn) { if (!registered) dispose = fn(); },
    slots: { inject() {} }, connection: {},
  });
  expect(registered).toEqual({ zh, en });
  dispose();
  expect(registered).toBeNull();
}

test("the cloud release carries complete modules and identical inputs give identical bytes", async () => {
  const cli = fileURLToPath(new URL("../image/build/cloud-release.mjs", import.meta.url));
  const scratch = await mkdtemp(join(tmpdir(), "cloud-dsh-build-test-"));
  try {
    const file = join(scratch, "plugin-image-catalog.json");
    const record = join(scratch, "dsh-target.json");
    const sample = await readFile(new URL("./catalog-fixture.json", import.meta.url), "utf8");
    await writeFile(file, sample);
    const env = { ...process.env, DSH_BUILD_CATALOG: file };
    const built = serverTarget(resolveTarget(), file);
    for (const directory of ["first", "second"]) {
      const modules = join(scratch, directory, "node_modules");
      const adapter = join(modules, "@deepseek-ai/dsh-llm-pi-ai/src");
      await mkdir(adapter, { recursive: true });
      await mkdir(join(modules, "@deepseek-ai/dsh"));
      await writeFile(join(modules, "@deepseek-ai/dsh/package.json"), JSON.stringify({ version: "0.2.2-rc.5" }));
      await writeFile(join(adapter, "config.ts"), "export const resolveProfiles = () => []\n");
      const process = Bun.spawnSync(["node", cli, join(scratch, directory, "release"), modules], {
        cwd: join(scratch, directory), env, stderr: "pipe",
      });
      expect(process.stderr.toString()).toBe("");
      expect(process.exitCode).toBe(0);
    }
    const first = join(scratch, "first/release");
    const second = join(scratch, "second/release");
    expect((await readdir(first)).sort()).toEqual(["managed.tar.gz", "release.json"]);
    const [bundle, same, descriptor] = await Promise.all([
      readFile(join(first, "managed.tar.gz")), readFile(join(second, "managed.tar.gz")),
      readFile(join(first, "release.json"), "utf8").then(JSON.parse),
    ]);
    expect(bundle.equals(same)).toBe(true);
    expect(descriptor).toEqual({
      format: 1, bootstrapApi: 1, dshVersion: "0.2.2-rc.5",
      bytes: bundle.length, sha256: createHash("sha256").update(bundle).digest("hex"),
    });

    const archive = gunzipSync(bundle);
    const files = new Map();
    let offset = 0;
    while (archive[offset] !== 0) {
      expect(archive.toString("ascii", offset + 257, offset + 262)).toBe("ustar");
      expect(archive[offset + 156]).toBe(48);
      const name = archive.toString("ascii", offset, offset + 100).split("\0")[0];
      const size = Number.parseInt(archive.toString("ascii", offset + 124, offset + 136), 8);
      files.set(name, archive.subarray(offset + 512, offset + 512 + size).toString());
      offset += 512 + Math.ceil(size / 512) * 512;
    }
    const local = join(scratch, "local");
    const builder = fileURLToPath(new URL("../image/build/local.mjs", import.meta.url));
    const buildLocal = () => Bun.spawnSync(["node", builder, local, join(scratch, "first/node_modules")], { env, stderr: "pipe" });
    // Same DSH version but a different architecture must never slip into a local release.
    expect(buildLocal().exitCode).not.toBe(0);
    await writeFile(record, JSON.stringify(built));
    await writeFile(file, sample.replaceAll("linux-x64", "linux-arm64"));
    expect(buildLocal().exitCode).not.toBe(0);
    await writeFile(file, sample);
    const build = buildLocal();
    expect(build.stderr.toString()).toBe("");
    expect(build.exitCode).toBe(0);
    expect(JSON.parse(await readFile(join(local, "injection.json"), "utf8")).catalogDigest).toBe(built.catalogDigest);
    for (const path of ["plugins/host.mjs", "app-export/host.mjs", "plugin-check.mjs"]) {
      const host = await readFile(join(local, path), "utf8");
      expect(host).toBe(files.get(path));
      expect(host).toContain("@img/sharp-linux-x64/sharp.node");
    }
    for (const name of ["appearance", "workbench", "app-export", "plugins", "resources"]) {
      checkClient(name, files.get(name + "/client.js"));
      checkClient(name, await readFile(join(local, name, "client.js"), "utf8"));
    }
    expect(archive.subarray(offset).equals(Buffer.alloc(1024))).toBe(true);
    expect([...files.keys()]).toEqual([...files.keys()].sort());
    expect(JSON.parse(files.get("managed.json")).entries.map(entry => entry.path)).toEqual([
      "appearance/host.mjs", "workbench/host.mjs", "runtime-sync.mjs", "resources/host.mjs", "plugins/host.mjs", "app-export/host.mjs",
    ]);
    const standalone = files.get("app-export/standalone.json");
    expect(await readFile(join(local, "app-export/standalone.json"), "utf8")).toBe(standalone);
    const trusted = await standaloneDescriptor({ name: "Fixture" });
    const digest = data => createHash("sha256").update(data).digest("hex");
    const { appearance, files: deployment } = JSON.parse(standalone);
    expect(digest(Buffer.from(appearance, "base64"))).toBe(trusted.appearanceSha256);
    expect(digest(JSON.stringify(deployment, null, 2) + "\n")).toBe(trusted.templateSha256);
    const chinese = deployment["README.md"];
    const english = deployment["README.en.md"];
    expect(english).toBeString();
    expect(chinese).toContain("[English](README.en.md)");
    expect(english).toContain("[简体中文](README.md)");
    expect(english.replace("[简体中文](README.md)", "")).not.toMatch(/\p{Script=Han}/u);
    expect(chinese).not.toContain("Standalone Linux application");
    for (const command of ["docker compose up -d --build", "docker compose exec app cat data/launch.url",
      "./install.sh", "./start.sh", "cat data/launch.url", "ssh -L 3080:127.0.0.1:3080 user@host"]) {
      expect(chinese).toContain(command);
      expect(english).toContain(command);
    }
    expect(deployment[".dockerignore"]).toContain("!README.en.md");
    // Both Linux launchers must scope this to the DSH process, not every tool in its environment.
    for (const launcher of [deployment["deploy.mjs"], files.get("relay.mjs")]) {
      expect(launcher).toMatch(/spawn\(process\.execPath,\s*\[\s*"--report-exclude-network",\s*\w+,\s*"web"/);
    }
    for (const path of ["workbench/host.mjs", "app-export/host.mjs", "app-export/standalone.json", "plugin-check.mjs",
      "skills/mothership-plugin-development/references/submission.md", "appearance/host.mjs", "appearance/client.js", "resources/host.mjs",
      "resources/client.js", "plugins/host.mjs", "plugins/client.js", "runtime-sync.mjs",
      "resource-runtime.mjs", "pi-ai-config.mjs", "managed.mjs", "api.mjs", "relay.mjs", "web-session.mjs", "plugin-query.mjs", "managed-overlay.mjs"]) {
      expect(files.get(path)?.length).toBeGreaterThan(0);
    }
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});
