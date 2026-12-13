import { expect, test } from "bun:test";
import { createConsoleExtensions } from "@mothership/console-extensions";
import { pack } from "@mothership/console-sdk";
import type { ObjectStore } from "@mothership/oss";
import type { Permissions } from "@mothership/authorization";
import { createApp } from "../app";
import { openDatabase } from "../db/database";
import { temporaryDatabase } from "./temporary-database";

const url = process.env.MOTHERSHIP_TEST_DATABASE_URL;
const origin = "http://localhost";
const base = "/api/console-extensions";
const examples = new URL("../../../examples/console-extensions/", import.meta.url);
async function example(folder: string, version = "1.0.0", override?: string) {
  const file = (name: string) => Bun.file(new URL(folder + "/" + name, examples));
  const manifest = await file("manifest.json").json();
  return pack(
    { ...manifest, version },
    override ?? (await file("server.mjs").text()),
    (await file("web.mjs").exists()) ? await file("web.mjs").text() : undefined,
  );
}

test.skipIf(!url)(
  "offline package review, restart, scoped APIs, rollback, safe boot and generation revocation",
  async () => {
    const { client } = openDatabase(url!);
    await using cleanup = { [Symbol.asyncDispose]: () => client.end() };
    await using isolated = await temporaryDatabase(url!, client);
    const objects = new Map<string, Uint8Array>();
    const objectStore: ObjectStore = {
      async put(key, bytes, options) {
        objects.set(key, bytes as Uint8Array);
        return options;
      },
      async read(key) {
        const bytes = objects.get(key)!;
        return { body: new Response(Buffer.from(bytes)).body!, metadata: { size: bytes.length, contentType: "application/zip" } };
      },
      async head() {
        return null;
      },
      async delete() {},
      close() {},
    };
    const permissions: Permissions = {
      "extension.read": "all",
      "extension.manage": "all",
      "extension.configure": "all",
      "knowledge.read": "all",
    };
    let loggedIn = true;
    const identity = {
      actor: async () =>
        loggedIn ? { userId: "owner", name: "Admin", email: "user@example.test", platformAdmin: false, permissions } : null,
    };
    const deps = { db: isolated.db, secret: crypto.randomUUID(), identity, origin, objectStore };
    async function boot(safe = false) {
      const ext = createConsoleExtensions({ ...deps, safe });
      await ext.start();
      const app = createApp(ext.plugin);
      const call = async (path: string, method = "GET", input?: unknown, headers: Record<string, string> = {}) => {
        const raw = input instanceof FormData;
        const response = await app.handle(
          new Request(origin + path, {
            method,
            headers: { origin, ...(raw ? {} : { "content-type": "application/json" }), ...headers },
            body: raw ? input : JSON.stringify(input),
          }),
        );
        const text = await response.text();
        const json = response.headers.get("content-type")?.includes("json") ? JSON.parse(text) : {};
        return { text, status: response.status, data: json.data, error: json.error };
      };
      return { ...ext, call };
    }
    let host = await boot();
    await using finish = { [Symbol.asyncDispose]: () => host.close() };
    async function upload(bytes: Uint8Array, revision = 0, confirm = true) {
      const form = new FormData();
      form.set("file", new File([Buffer.from(bytes)], "extension.zip"));
      const preview = await host.call(base + "/packages", "POST", form);
      if (!confirm || preview.status !== 200) return preview;
      form.set("digest", preview.data.digest);
      form.set("revision", String(revision));
      return host.call(base + "/packages", "POST", form);
    }
    const catalog = () => host.call(base + "/catalog");
    const original = await example("langfuse");
    loggedIn = false;
    expect((await catalog()).status).toBe(401);
    expect((await host.call(base + "/appearance")).data).toBeNull();
    loggedIn = true;
    delete permissions["extension.manage"];
    expect((await upload(original)).status).toBe(403);
    expect((await host.call(base)).status).toBe(403);
    permissions["extension.manage"] = "all";
    expect((await upload(original, 0, false)).status).toBe(200);
    expect(objects.size).toBe(0);
    expect((await upload(original)).data.revision).toBe(1);
    expect((await upload(original)).data.revision).toBe(1);
    expect((await upload(await example("enterprise"))).status).toBe(200);
    const conflict = pack({ format: 1, key: "another-brand", sdk: "^1", version: "1.0.0", appearance: { name: "Other" } });
    expect((await upload(conflict)).status).toBe(409);
    expect((await catalog()).data).toEqual([]);
    await host.close();
    host = await boot();
    const [item] = (await catalog()).data;
    expect(item.key).toBe("acme-langfuse");
    expect(item.slots).toHaveLength(1);
    expect((await host.call(base + "/appearance")).data.name).toBe("青屿协作");
    const [type] = await host.registry();
    expect(
      await type.run({ definition: { template: "v1 {period}" }, input: { period: "2026" }, signal: new AbortController().signal }),
    ).toBe("v1 2026");
    const prefix = "/api/v1/extensions/" + item.id;
    const asset = prefix + "/assets/" + item.digest;
    expect((await host.call(asset)).text).toContain("function register");
    const headers = { "X-Mothership-Generation": item.generation };
    const write = (h = headers) =>
      host.call(prefix + "/operations/settings", "PUT", { project: "demo", secretKey: "opaque", revision: 0 }, h);
    const read = (generation: string) =>
      host.call(prefix + "/operations/status", "GET", undefined, { "X-Mothership-Generation": generation });
    delete permissions["extension.configure"];
    expect((await write()).status).toBe(403);
    delete permissions["extension.read"];
    expect((await catalog()).data).toEqual([]);
    expect((await read(item.generation)).status).toBe(403);
    expect((await host.call(asset)).status).toBe(403);
    permissions["extension.read"] = permissions["extension.configure"] = "all";
    expect((await write({ ...headers, origin: "http://other.test" } as typeof headers)).status).toBe(403);
    expect((await write()).data.revision).toBe(1);
    expect((await write()).status).toBe(409);
    expect((await read(item.generation)).data).toEqual({ project: "demo", configured: true, revision: 1 });
    expect((await host.call(base)).text).not.toContain("opaque");
    const broken = 'export function activate() { throw Error("opaque") }';
    expect((await upload(await example("langfuse", "1.0.0", broken), 1)).status).toBe(409);
    expect((await upload(await example("langfuse", "1.1.0", broken), 1)).status).toBe(200);
    const other = await boot();
    expect((await read(item.generation)).status).toBe(404);
    await host.close();
    host = other;
    expect((await catalog()).data).toEqual([]);
    const failed = (await host.call(base)).data.items.find((i: { id: string }) => i.id === item.id);
    expect(failed.failure).toContain("激活失败");
    expect(failed.running).toBeNull();
    expect(failed.failure).not.toContain("opaque");
    const select = (revision: number, digest: string | null) =>
      host.call(base + "/acme-langfuse/selection", "PUT", { revision, digest });
    expect((await select(1, item.digest)).status).toBe(409);
    expect((await select(2, item.digest)).status).toBe(200);
    await host.close();
    host = await boot();
    expect((await write()).status).toBe(409);
    const [restored] = (await catalog()).data;
    expect((await read(restored.generation)).data.configured).toBe(true);
    expect((await upload(await example("langfuse", "1.2.0"), 3)).status).toBe(200);
    expect((await read(restored.generation)).status).toBe(200);
    await host.close();
    host = await boot();
    const [upgraded] = (await catalog()).data;
    expect(upgraded.id).toBe(item.id);
    expect(upgraded.digest).not.toBe(item.digest);
    expect((await read(upgraded.generation)).data.project).toBe("demo");
    expect((await host.call(asset)).status).toBe(404);
    expect((await select(4, null)).status).toBe(200);
    await host.close();
    host = await boot();
    expect((await host.call(asset)).status).toBe(404);
    expect((await read(restored.generation)).status).toBe(404);
    await host.close();
    const enterprise = (file: string) => Bun.file(new URL("enterprise/" + file, examples));
    const manifest = await enterprise("manifest.json").json();
    const groups = [{ key: "analytics", title: "数据分析", order: 300 }];
    const custom = pack(
      {
        ...manifest, sdk: "^1.1.0", version: "1.1.0", groups,
        pages: [{ key: "templates", title: "自定义模板", requires: ["extension.configure"] }],
        resources: [{ ...manifest.resources[0], pageKey: "templates", group: "analytics" }],
      },
      await enterprise("server.mjs").text(),
      "export function register(){}",
    );
    host = await boot();
    expect((await upload(custom, 1)).status).toBe(200);
    await host.close();
    host = await boot();
    expect((await catalog()).data).toEqual([]);
    permissions["extensionResource.read"] = "all";
    const [bound] = (await catalog()).data;
    expect(bound.pages[0].resourceType).toBe("acme-enterprise.report");
    const actor = (await identity.actor())!;
    const [registered] = await host.registry(undefined, actor);
    expect(registered?.groups).toEqual(groups);
    expect(registered?.pageKey).toBe("templates");
    delete permissions["extension.configure"];
    expect(await host.registry(undefined, actor)).toEqual([]);
    expect((await catalog()).data).toEqual([]);
    expect((await host.call("/api/v1/extensions/" + bound.id + "/assets/" + bound.digest)).status).toBe(403);
    await host.close();
    host = await boot(true);
    expect(await host.registry()).toEqual([]);
    expect(await host.appearance()).toBeNull();
    expect((await host.call(base)).data.safe).toBe(true);
    await host.close();
    for (const bytes of objects.values()) bytes[0] ^= 1;
    host = await boot();
    expect(await host.appearance()).toBeNull();
    expect(await host.registry()).toEqual([]);
    expect((await host.call(base)).text).toContain("归档摘要不符");
  },
  15000,
);
