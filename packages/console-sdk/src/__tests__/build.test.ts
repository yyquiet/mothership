import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unpack } from "../index";
import { buildExtension } from "../pack";

// 在 SDK 下构建以复用锁定的 semver，再到无 node_modules 的目录加载实际产物。
async function build(web: string, server?: string, extras: Record<string, string> = {}) {
  const dir = await mkdtemp(join(import.meta.dir, "fixture-"));
  try {
    const source = `import { z } from "zod";
      export default {
        key: "demo", name: "Demo", version: "1.0.0",
        entry: { web: "web.tsx", ${server ? 'server: "server.ts"' : ""} },
        contributes: {
          pages: [{ key: "demo", title: "Demo" }],
          ${server ? 'operations: [{key: "info", method: "GET", output: z.strictObject({ major: z.number() })}]' : ""}
        }
      }`;
    await writeFile(join(dir, "extension.ts"), source);
    await writeFile(join(dir, "web.tsx"), web);
    if (server) await writeFile(join(dir, "server.ts"), server);
    for (const [name, text] of Object.entries(extras)) await Bun.write(join(dir, name), text);
    const bytes = await buildExtension(dir);
    expect(await buildExtension(dir)).toEqual(bytes);
    return unpack(bytes);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("Web 和 Bun 各自内联 CommonJS 依赖，产物离线加载并使用宿主 React", async () => {
  const { server, web } = await build(
    `import semver from "semver";
      export function register({ React }) {
        return { pages: { demo() {
          const [version] = React.useState("1.2.3");
          return <span>{semver.minor(version)} require(example)</span>;
        } } };
      }`,
    `import semver from "semver";
      export function activate() { return { handlers: { info: () => ({ major: semver.major("1.2.3") }) } }; }`,
  );
  const runtime = await mkdtemp(join(tmpdir(), "sdk-runtime-"));
  try {
    await writeFile(join(runtime, "web.mjs"), web!);
    await writeFile(join(runtime, "server.mjs"), server!);
    const result = Bun.spawnSync([process.execPath, "--no-install", "-e", `
      import { activate } from "./server.mjs";
      import { register } from "./web.mjs";
      import React from ${JSON.stringify(import.meta.resolve("react"))};
      import { renderToStaticMarkup } from ${JSON.stringify(import.meta.resolve("react-dom/server"))};
      console.log(activate().handlers.info().major, renderToStaticMarkup(React.createElement(register({React}).pages.demo)));
    `], { cwd: runtime });
    expect(result.stderr.toString()).toBe("");
    expect(result.exitCode).toBe(0);
    expect(result.stdout.toString()).toBe("1 <span>2 require(example)</span>\n");
  } finally {
    await rm(runtime, { recursive: true, force: true });
  }
});

test("拒绝缺少依赖、原生模块、多产物和非独立 Web 依赖，标出入口", async () => {
  for (const name of ["missing-sdk-dependency", "./addon.node", "./style.css", "react", "react/jsx-runtime", "node:fs", "fs"]) {
    const source = `import * as dep from "${name}"; export function register(){ return dep }`;
    await expect(build(source, undefined, { "addon.node": "", "style.css": "body{display:block}" }))
      .rejects.toMatchObject({ params: { entry: "web.mjs" } });
  }
  await expect(build('import addon from "native-addon"; export function register(){return addon}', undefined, {
    "node_modules/native-addon/package.json": '{"main":"index.node"}',
    "node_modules/native-addon/index.node": "",
  })).rejects.toMatchObject({ code: "SDK_ENTRY_IMPORT", params: { entry: "web.mjs" } });
  await expect(build("export function register(){}", "export function activate(name){const {require}=import.meta;return require(name)}"))
    .rejects.toMatchObject({ code: "SDK_ENTRY_IMPORT", params: { entry: "server.mjs" } });
  await expect(build("export function register(){}", "export function activate(name){return require(name)}"))
    .rejects.toMatchObject({ code: "SDK_ENTRY_IMPORT", params: { entry: "server.mjs" } });
});

test("CLI 定位缺失依赖的入口，跨语言保留安全诊断，不回显依赖名和路径", async () => {
  const dir = await mkdtemp(join(tmpdir(), "sdk-secret-"));
  try {
    await writeFile(join(dir, "extension.ts"), 'export default {entry:{web:"page.ts"}}');
    await writeFile(join(dir, "page.ts"), 'import dep from "private-package"; export function register(){return dep}');
    for (const lang of ["en_US.UTF-8", "zh_CN.UTF-8"]) {
      const result = Bun.spawnSync([process.execPath, join(import.meta.dir, "../pack.ts"), dir], { cwd: dir, env: { LC_ALL: lang } });
      expect(result.exitCode).toBe(1);
      expect(result.stdout.toString()).toBe("");
      expect(result.stderr.toString()).toMatch(/^\[SDK_BUILD_RESOLVE\] [a-zA-Z .]+ Entry: web\.mjs\.\n$/);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
