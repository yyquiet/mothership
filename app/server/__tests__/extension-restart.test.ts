import { expect, test } from "bun:test";
import { createConsoleExtensions } from "@mothership/console-extensions";
import type { Permissions } from "@mothership/authorization";
import { createApp } from "../app";
import { openDatabase } from "../db/database";
import { temporaryDatabase } from "./temporary-database";

const url = process.env.MOTHERSHIP_TEST_DATABASE_URL;
test.skipIf(!url)(
  "only confirmed single-instance restarts run once, after origin, permission and intent checks",
  async () => {
    const { client } = openDatabase(url!);
    await using finish = { [Symbol.asyncDispose]: () => client.end() };
    await using isolated = await temporaryDatabase(url!, client);
    const origin = "http://localhost",
      path = origin + "/api/console-extensions";
    const permissions: Permissions = { "extension.manage": "all" };
    const actor = { userId: "operator", name: "Operator", email: "test@example.com", platformAdmin: false, permissions };
    let exits = 0;
    async function boot(automatic: boolean) {
      const mod = createConsoleExtensions({
        db: isolated.db,
        identity: { actor: async () => actor, membership: async () => null },
        secret: crypto.randomUUID(),
        objectStore: null,
        origin,
        restart: automatic
          ? () => {
              exits++;
            }
          : undefined,
      });
      await mod.start();
      const app = createApp(mod.plugin);
      const status = async () => (await (await app.handle(new Request(path))).json()).data.restart;
      const send = (data: unknown, source = origin) =>
        app.handle(
          new Request(path + "/restart", {
            method: "POST",
            headers: { origin: source, "Content-Type": "application/json" },
            body: JSON.stringify(data),
          }),
        );
      return { status, send, close: mod.close };
    }
    const manual = await boot(false);
    expect((await manual.status()).mode).toBe("denied");
    permissions["extension.restart"] = "all";
    expect((await manual.status()).mode).toBe("manual");
    const { bootId, snapshot } = await manual.status();
    const data = { bootId, snapshot, requestId: crypto.randomUUID() };
    expect((await manual.send(data)).status).toBe(409);
    await manual.close();
    const service = await boot(true);
    expect((await service.send(data)).status).toBe(409);
    const fresh = await service.status();
    const valid = { ...data, bootId: fresh.bootId, snapshot: fresh.snapshot };
    expect(fresh.mode).toBe("automatic");
    const rejected = await service.send(valid, "http://other.test");
    expect(rejected.status).toBe(403);
    expect((await rejected.json()).error.code).toBe("INVALID_ORIGIN");
    delete permissions["extension.restart"];
    expect((await service.send(valid)).status).toBe(403);
    permissions["extension.restart"] = "all";
    expect((await service.send({ ...valid, snapshot: "a".repeat(64) })).status).toBe(409);
    expect((await service.send({ ...valid, command: "invalid" })).status).toBe(422);
    expect(exits).toBe(0);
    const results = await Promise.all([service.send(valid), service.send(valid)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await service.status()).pending).toBe(true);
    await Bun.sleep(400);
    expect(exits).toBe(1);
    await service.close();
    const next = await boot(true);
    const newer = await next.status();
    expect(newer.bootId).not.toBe(fresh.bootId);
    expect((await next.send({ ...valid, bootId: newer.bootId })).status).toBe(409);
    expect((await next.status()).pending).toBe(false);
    await next.close();
  },
  15000,
);
