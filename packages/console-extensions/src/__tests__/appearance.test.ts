import { expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { isSupportedManifest, pack } from "@mothership/console-sdk";
import { forestTheme } from "@mothership/ui/theme";
import { artifact, installation } from "../../db/schema";
import { inspectArchive } from "../services/archive";
import { createRuntime } from "../services/runtime";
import { themeService } from "../services/themes";

const url = process.env.MOTHERSHIP_TEST_DATABASE_URL;

test("brand and member reads share bounded checkouts and workbench returns the resolved artifact digest", async () => {
  const gate = Promise.withResolvers<void>();
  let checkouts = 0;
  const statements: string[] = [];
  const db = {
    async transaction<T>(read: (tx: unknown) => Promise<T>) {
      checkouts++;
      await gate.promise;
      return read({
        execute: async (statement: unknown) => statements.push(JSON.stringify(statement)),
        select: () => ({ from: () => ({ where: async () => [{ defaultKey: "live", allowedKeys: [], revision: 1 }] }) }),
      });
    },
  } as unknown as PostgresJsDatabase;
  const digest = "a".repeat(64);
  const service = themeService(db, { hasLive: () => true, active: async () => [
    { key: "live", name: "Live", digest, theme: forestTheme },
  ] });
  const brand = () => service.brand(async () => ({ name: "Acme" }));
  try {
    const burst = Array.from({ length: 10 }, brand);
    const member = service.workbench("member");
    expect(await Promise.all(burst)).toEqual(Array(10).fill(null));
    expect(await member).toBeNull();
    expect(checkouts).toBe(2);
  } finally { gate.resolve(); }
  await Bun.sleep(0);
  expect(statements).toEqual([]);
  expect(await brand()).toEqual({ name: "Acme" });
  expect(statements[0]).toContain("lock_timeout");
  expect(statements[0]).toContain("statement_timeout");
  expect(await service.workbench("member")).toMatchObject({ themeKey: "live", digest });
});

// Lock and upgrade tests must never lock the shared test database's installation table.
async function withRuntime(run: (runtime: ReturnType<typeof createRuntime>, db: PostgresJsDatabase, queries: string[]) => Promise<void>) {
  const admin = drizzle(url!).$client;
  const name = "appearance_test_" + crypto.randomUUID().replaceAll("-", "");
  try {
    await admin`create database ${admin(name)}`;
    const target = new URL(url!);
    target.pathname = "/" + name;
    const queries: string[] = [];
    const db = drizzle({ connection: { url: target.href, max: 10 }, logger: { logQuery: query => queries.push(query) } });
    try {
      await migrate(db, { migrationsFolder: new URL("../../../../app/drizzle/", import.meta.url).pathname });
      const files = new Map<string, Uint8Array>();
      const runtime = createRuntime({
        db, origin: "http://localhost", secret: "fixture",
        identity: { activePlatformPermission: async () => true, actor: async () => null, membership: async () => null },
        objectStore: {
          async put(key, bytes, options) { files.set(key, bytes as Uint8Array); return options; },
          async read(key) {
            const bytes = files.get(key)!;
            return { body: new Response(Buffer.from(bytes)).body!, metadata: { size: bytes.length, contentType: "application/zip" } };
          },
          async *list() {}, async head() { return null; }, async delete(key) { files.delete(key); }, close() {},
        },
      });
      try { await run(runtime, db, queries); } finally { await runtime.close(); }
    } finally {
      await db.$client.end();
      await admin`drop database ${admin(name)}`;
    }
  } finally { await admin.end(); }
}

test.skipIf(!url)("brand-only workbenches stop waiting for installation locks and leave pool capacity for authentication", () =>
  withRuntime(async (runtime, db, queries) => {
    const bytes = pack({ key: "company", name: "Company", version: "1.0.0", host: "^2", contributes: { appearance: { name: "Acme" } } });
    const brand = await inspectArchive(bytes);
    await runtime.repo.select(brand.manifest.key, brand.digest, 0, "admin", { ...brand, bytes });
    await runtime.start();
    queries.length = 0;
    expect(await runtime.workbenchAppearance("member")).toEqual({ brand: { name: "Acme" }, theme: null });
    await db.transaction(async lock => {
      await lock.execute(sql`lock table console_extension in access exclusive mode`);
      const burst = Promise.all(Array.from({ length: 10 }, () => runtime.workbenchAppearance("member")));
      const legacy = runtime.appearance();
      // Probe the same pool before releasing the lock, as the gateway does for its second identity check.
      await Bun.sleep(25);
      expect(await Promise.race([db.execute(sql`select 1`).then(() => true), Bun.sleep(1000).then(() => false)])).toBe(true);
      expect(await Promise.race([burst, Bun.sleep(1500).then(() => [])])).toEqual(Array(10).fill({ brand: null, theme: null }));
      expect(await Promise.race([legacy, Bun.sleep(1500).then(() => "blocked")])).toBeNull();
      const blocked = await lock.execute(sql`select pid from pg_locks where relation = 'console_extension'::regclass
        and database = (select oid from pg_database where datname = current_database()) and not granted`);
      expect(blocked).toHaveLength(0);
    });
    expect(await runtime.appearance()).toEqual({ name: "Acme" });
    expect(queries.some(query => query.includes("lock_timeout") && query.includes("statement_timeout"))).toBe(true);
    expect(queries.some(query => query.includes("console_extension_theme_"))).toBe(false);
  }), 30000);

test.skipIf(!url)("a copy-only legacy theme can upgrade without making its stripped history selectable", () =>
  withRuntime(async (runtime, db, queries) => {
    const key = "upgraded-theme";
    const bytes = pack({ key, name: "Upgrade", version: "1.1.0", host: "^2", contributes: { theme: forestTheme } });
    const next = await inspectArchive(bytes);
    const old = { ...next.manifest, version: "1.0.0", theme: { ...forestTheme, copy: {
      console: { "zh-CN": { "common.save": "x".repeat(128 * 1024) } },
    } } };
    expect(isSupportedManifest(old, "history")).toBe(false);
    const digest = "b".repeat(64);
    const [row] = await db.insert(installation).values({ key, desired: digest, revision: 1 }).returning();
    await db.insert(artifact).values({ key, version: old.version, digest, manifest: old });
    const { repo } = runtime;
    expect(await repo.preview(next)).toMatchObject({ revision: 1 });
    await repo.select(key, next.digest, 1, "admin", { ...next, bytes });
    await runtime.start();
    await runtime.themes.configure("admin", { revision: 0, defaultKey: key, allowedKeys: [] });
    expect((await runtime.workbenchAppearance("member")).theme).toMatchObject({ themeKey: key, digest: next.digest });
    queries.length = 0;
    for (let i = 0; i < 3; i++) {
      const { items: [item] } = await runtime.summary({
        userId: "admin", email: "admin@example.test", platformAdmin: false, permissions: { "extension.manage": "all" },
      });
      expect(item.running).toBe(next.digest);
      expect(item.history.map(h => h.available)).toEqual([false, true]);
      expect(item.history[0].manifest.theme).not.toHaveProperty("copy");
      expect(isSupportedManifest(item.history[0].manifest, "history")).toBe(true);
      expect(Buffer.byteLength(JSON.stringify(item))).toBeLessThan(16 * 1024);
    }
    expect(queries.filter(query => query.includes("#- '{theme,copy}'"))).toHaveLength(3);
    expect(queries.some(query => query.includes("console_extension_theme_"))).toBe(false);
    await expect(repo.themePreview(row.id, digest)).rejects.toMatchObject({ code: "EXTENSION_CONTRACT_INVALID" });
    await expect(repo.select(key, digest, 2, "admin")).rejects.toMatchObject({ code: "EXTENSION_CONTRACT_INVALID" });
  }), 30000);
