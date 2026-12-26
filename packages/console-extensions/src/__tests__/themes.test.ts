import { describe, expect, test } from "bun:test";
import type { ThemeContribution } from "@mothership/console-sdk";
import { colors, darkColors } from "@mothership/ui/theme";
import { createConsoleExtensions } from "../index";
import { themeRepository } from "../repositories/themes";
import { loginProjection, memberTheme, themeService, workbenchProjection } from "../services/themes";
import type { Dependencies } from "../types";

const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jP1sAAAAASUVORK5CYII=";
const platform: ThemeContribution = {
  themeApiVersion: 1,
  light: { ...colors, link: colors.brand },
  dark: { ...darkColors, link: darkColors.brand },
  metrics: { font: "system", fontSize: 14, headingSize: 24, controlHeight: 38, radius: 9, cardRadius: 16, selectionRadius: 8, spacing: 8 },
  targets: { login: true, workbench: true },
  assets: { scene: png, agent: png, brandEmblem: png, modelEmblem: png },
};
const personal: ThemeContribution = { ...platform, targets: {} };
const platformDigest = "a".repeat(64);
const personalDigest = "b".repeat(64);
const active = [
  { key: "platform", name: "Platform", digest: platformDigest, theme: platform },
  { key: "personal", name: "Personal", digest: personalDigest, theme: personal },
];
const policy = { defaultKey: "platform", allowedKeys: ["personal"], revision: 1 };
const noDb = new Proxy({} as Dependencies["db"], {
  get() { throw new Error("Unexpected database access"); },
});

describe("console theme policy", () => {
  test("member choices are allowlisted independently of the default", () => {
    expect(memberTheme(active, policy, "personal")).toEqual({
      defaultKey: "platform", selectedKey: "personal", choices: [{ key: "personal", name: "Personal" }], digest: personalDigest, theme: personal,
    });
    expect(memberTheme(active, { ...policy, allowedKeys: [] }, "personal")).toEqual({
      defaultKey: "platform", selectedKey: null, choices: [], digest: platformDigest, theme: platform,
    });
  });

  test("ineligible selections fall back to the explicit default, never another allowed theme", () => {
    expect(memberTheme([active[0]!], policy, "personal").theme).toBe(platform);
    expect(memberTheme([active[1]!], policy, null).theme).toBeNull();
    expect(memberTheme([], policy, "personal")).toEqual({
      defaultKey: null, selectedKey: null, preferenceUnavailable: true, choices: [], theme: null,
    });
  });

  test("login strips all assets and target flags; workbench retains only the scene and does not override opt-out", () => {
    expect(loginProjection(platform)).toEqual({
      themeApiVersion: 1, light: platform.light, dark: platform.dark, metrics: platform.metrics,
    });
    expect(loginProjection(personal)).toBeNull();
    expect(workbenchProjection(platform)?.assets).toEqual({ scene: png });
    expect(workbenchProjection(memberTheme(active, policy, "personal").theme)).toBeNull();
  });

  test("without live projections login and workbench skip policy reads", async () => {
    const themes = themeService(noDb, {
      hasLive: () => false,
      active: async () => { throw new Error("Unexpected activation lookup"); },
    });
    expect(await themes.login()).toBeNull();
    expect(await themes.workbench("member")).toBeNull();
  });

  test("concurrent login theme reads share one bounded transaction and degrade to null on DB error", async () => {
    let transactions = 0;
    let release!: () => void;
    let fail = false;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const fakeDb = {
      transaction: async <T,>(fn: (tx: unknown) => Promise<T>) => {
        transactions++;
        if (fail) throw new Error("lock timeout");
        await gate;
        const tx = {
          execute: async () => [],
          select: () => ({ from: () => ({ where: async () => [{ id: 1, defaultKey: "platform", allowedKeys: [], revision: 1 }] }) }),
        };
        return fn(tx);
      },
    } as unknown as Dependencies["db"];
    const themes = themeService(fakeDb, {
      hasLive: target => target === "login",
      active: async () => [{ key: "platform", name: "Platform", digest: platformDigest, theme: platform }],
    });
    const burst = Promise.all(Array.from({ length: 16 }, () => themes.login()));
    release();
    const results = await burst;
    expect(transactions).toBe(1);
    expect(results.every(entry => entry?.light.brand === platform.light.brand)).toBe(true);

    fail = true;
    expect(await themes.login()).toBeNull();
  });

  test("a committed policy change detaches the previous login snapshot without detaching a newer read", async () => {
    const gates = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    let reads = 0;
    const db = {
      transaction: async (fn: (tx: unknown) => Promise<unknown>, options?: { accessMode: string }) => {
        const index = options?.accessMode === "read only" ? reads++ : -1;
        const result = await fn({
          execute: async () => [],
          select: () => ({ from: () => ({ where: async () => [{ defaultKey: index === 0 ? "platform" : null, allowedKeys: [], revision: 2 }] }) }),
        });
        if (index >= 0) await gates[index]?.promise;
        return result;
      },
    } as unknown as Dependencies["db"];
    const themes = themeService(db, { hasLive: () => true, active: async () => active }, async () => true);
    const old = themes.login();
    await themes.configure("admin", { defaultKey: null, allowedKeys: [], revision: 2 });
    const fresh = themes.login();
    gates[0]!.resolve();
    expect(await old).toEqual(loginProjection(platform));
    const concurrent = themes.login();
    gates[1]!.resolve();
    expect(await Promise.all([fresh, concurrent])).toEqual([null, null]);
    expect(reads).toBe(2);
  });

  test("member polls time out in the pool without releasing permits until late checkouts settle", async () => {
    const gate = Promise.withResolvers<void>();
    let checkouts = 0, statements = 0;
    const db = {
      transaction: async <T,>(fn: (tx: unknown) => Promise<T>) => {
        checkouts++;
        await gate.promise;
        return fn({
          execute: async () => { statements++; },
          select: () => ({ from: () => ({ where: async () => [{ ...policy, allowedKeys: [] }] }) }),
        });
      },
    } as unknown as Dependencies["db"];
    const themes = themeService(db, { hasLive: () => true, active: async () => active });
    const fallback = { defaultKey: null, selectedKey: null, choices: [], theme: null };
    try {
      const polls = await Promise.all([themes.member("one"), themes.member("two")]);
      expect(polls).toEqual([fallback, fallback]);
      expect(await themes.member("three")).toEqual(fallback);
      expect(checkouts).toBe(2);
    } finally { gate.resolve(); }
    await Bun.sleep(0);
    expect(statements).toBe(0);
    expect((await themes.member("one")).theme).toEqual(platform);
    expect(statements).toBe(1);
  });

  test("an explicit built-in choice overrides the default even without an external projection", () => {
    const config = { ...policy, allowedKeys: ["builtin:forest"] };
    expect(memberTheme(active, config, "builtin:forest")).toEqual({
      defaultKey: "platform", selectedKey: "builtin:forest", choices: [{ key: "builtin:forest", name: "Forest" }], theme: null,
    });
    expect(memberTheme(active, config, null).theme).toBe(platform);
    expect(memberTheme(active, policy, "builtin:forest").theme).toBe(platform);
  });

  test("only a current, authorized digest can elide the resolved theme", () => {
    const cached = memberTheme(active, policy, "personal", personalDigest);
    expect(cached).toEqual({ selectedKey: "personal", defaultKey: "platform", choices: [{ key: "personal", name: "Personal" }],
      digest: personalDigest, unchanged: true, theme: null });
    expect(JSON.stringify(cached)).not.toContain(png);
    const upgraded = { ...active[1]!, digest: "c".repeat(64) };
    for (const replacement of [
      memberTheme([upgraded], policy, "personal", personalDigest),
      memberTheme(active, { ...policy, allowedKeys: [] }, "personal", personalDigest),
      memberTheme([active[0]!], policy, "personal", personalDigest),
      memberTheme(active, policy, null, personalDigest),
    ]) {
      expect(replacement).not.toHaveProperty("unchanged");
      expect(replacement.digest).not.toBe(personalDigest);
      expect(replacement.theme?.assets?.scene).toBe(png);
    }
    expect(memberTheme([], policy, "personal", personalDigest)).toEqual({
      defaultKey: null, selectedKey: null, preferenceUnavailable: true, choices: [], theme: null,
    });
  });

  test("themeService.workbench resolves selected, default, explicit Forest, and opt-out themes", async () => {
    const optOut: ThemeContribution = { ...platform, targets: { login: true, workbench: false } };
    let storedPolicy = { defaultKey: "platform" as string | null, allowedKeys: ["personal", "builtin:forest"], revision: 1 };
    let storedPreference: string | null = null;
    let queryCount = 0;
    const fakeDb = {
      transaction: async <T,>(fn: (tx: unknown) => Promise<T>) => {
        queryCount = 0;
        const tx = {
          execute: async () => [],
          select: () => ({
            from: () => ({
              where: async () => {
                queryCount++;
                if (queryCount === 1) return [{ id: 1, ...storedPolicy }];
                return storedPreference === null ? [] : [{ key: storedPreference === "builtin:forest" ? null : storedPreference }];
              },
            }),
          }),
        };
        return fn(tx);
      },
    } as unknown as Dependencies["db"];
    const themes = themeService(fakeDb, {
      hasLive: target => target === "workbench",
      active: async () => [
        { key: "platform", name: "Platform", digest: platformDigest, theme: platform },
        { key: "personal", name: "Personal", digest: personalDigest, theme: optOut },
      ],
    });

    const defaultResult = await themes.workbench("member-1");
    expect(defaultResult?.themeKey).toBe("platform");
    expect(defaultResult?.assets).toEqual({ scene: png });

    // Explicit Forest choice returns null even when platform default has workbench enabled.
    storedPreference = "builtin:forest";
    expect(await themes.workbench("member-1")).toBeNull();

    // Selecting a theme with targets.workbench: false returns null (never falls back to platform default).
    storedPreference = "personal";
    expect(await themes.workbench("member-1")).toBeNull();

    // Unavailable preference falls back to platform default.
    storedPreference = "retired";
    storedPolicy = { ...storedPolicy, allowedKeys: ["retired"] };
    const fallbackResult = await themes.workbench("member-1");
    expect(fallbackResult?.themeKey).toBe("platform");
  });

  test("themeRepository sets lock and statement timeouts before selectionLock and on manager policy reads", async () => {
    const executed: string[] = [];
    let failOnLock = false;
    const sqlText = (query: unknown) => JSON.stringify(query);
    const fakeDb = {
      transaction: async <T,>(fn: (tx: unknown) => Promise<T>) => {
        const tx = {
          execute: async (query: unknown) => {
            const text = sqlText(query);
            executed.push(text);
            if (failOnLock && text.includes("pg_advisory_xact_lock")) {
              throw Object.assign(new Error("lock timeout"), { cause: { code: "55P03" } });
            }
            return [];
          },
        };
        return fn(tx);
      },
    } as unknown as Dependencies["db"];
    const repo = themeRepository(fakeDb);

    await repo.write(async () => "ok");
    expect(executed).toHaveLength(2);
    expect(executed[0]).toContain("lock_timeout");
    expect(executed[0]).toContain("statement_timeout");
    expect(executed[1]).toContain("pg_advisory_xact_lock");

    failOnLock = true;
    await expect(repo.write(async () => "never")).rejects.toMatchObject({ status: 503, code: "EXTENSION_THEME_STORAGE_TIMEOUT" });
    failOnLock = false;

    executed.length = 0;
    await repo.read(async () => "policy");
    expect(executed).toHaveLength(1);
    expect(executed[0]).toContain("lock_timeout");
    expect(executed[0]).toContain("statement_timeout");

    await expect(repo.read(async () => {
      throw Object.assign(new Error("statement timeout"), { cause: { code: "57014" } });
    })).rejects.toMatchObject({ status: 503, code: "EXTENSION_THEME_STORAGE_TIMEOUT" });
  });
});

describe("console theme routes", () => {
  const origin = "http://localhost";
  const deps: Dependencies = {
    db: noDb, origin, secret: "fixture", objectStore: null,
    identity: { actor: async () => null, membership: async () => null },
  };

  test("member and manager endpoints reject unauthenticated callers before touching the database", async () => {
    const { plugin } = createConsoleExtensions(deps);
    for (const path of ["theme", "theme/policy"]) {
      for (const method of ["GET", "PUT"]) {
        const response = await plugin.handle(new Request(`${origin}/api/console-extensions/${path}`, { method }));
        expect(response.status).toBe(401);
      }
    }
  });

  test("an account cannot write a preference or policy cross-origin", async () => {
    const { plugin } = createConsoleExtensions({
      ...deps, identity: { ...deps.identity, actor: async () => ({ userId: "member" }) as NonNullable<Awaited<ReturnType<Dependencies["identity"]["actor"]>>> },
    });
    for (const path of ["theme", "theme/policy"]) {
      const response = await plugin.handle(new Request(`${origin}/api/console-extensions/${path}`, {
        method: "PUT", headers: { origin: "http://other.invalid", "content-type": "application/json" }, body: "{}",
      }));
      expect(response.status).toBe(403);
    }
  });
});
