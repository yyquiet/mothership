import { and, count, eq, inArray, isNull, or, sql } from "drizzle-orm";
import type { PostgresJsDatabase as DB } from "drizzle-orm/postgres-js";
import { activePlatformPermission } from "@mothership/identity";
import { artifact, extensionEvent, installation, themePolicy, themePreference } from "../../db/schema";
import { builtinForestKey, type ThemeConfirmation, type ThemeImpact } from "../../contracts";
import { ExtensionError } from "../types";
import { selectionLock } from "./service-bindings";

export type ThemePolicy = { defaultKey: string | null; allowedKeys: string[]; revision: number };

// The route check may predate a wait for selectionLock. Lock the current account
// and platform roles in the same transaction as the change and its audit event.
export async function requireThemeManager(tx: DB, actorId: string, check = activePlatformPermission) {
  if (!await check(tx, actorId, "extension.manage"))
    throw new ExtensionError(403, "Extension management permission required.", "PERMISSION_DENIED");
}

// Preserve the installation FK for external keys. Forest has no installation row.
function preferencesFor(keys: string[]) {
  const external = inArray(themePreference.key, keys.filter(key => key !== builtinForestKey));
  return keys.includes(builtinForestKey) ? or(external, isNull(themePreference.key)) : external;
}

/** Only aggregate counts are exposed to managers, never account preferences. */
export async function themeImpacts(tx: DB, keys: string[], policy: ThemePolicy) {
  const rows = await tx.select({ key: themePreference.key, selections: count() }).from(themePreference)
    .where(preferencesFor(keys)).groupBy(themePreference.key);
  const counts = new Map(rows.map(row => [row.key ?? builtinForestKey, row.selections]));
  const allowed = new Set(policy.allowedKeys);
  return new Map(keys.map(key => [key, {
    revision: policy.revision, isDefault: key === policy.defaultKey,
    allowed: allowed.has(key), selections: counts.get(key) ?? 0,
  }]));
}

// Bound both selection-lock waits and theme table access so a blocked lock or table
// rolls back promptly instead of stranding pool connections or blocking extension recovery.
export async function withThemeStorage<T>(tx: DB, run: () => Promise<T>) {
  try {
    await tx.execute(sql`select set_config('lock_timeout', '500ms', true), set_config('statement_timeout', '2s', true)`);
    return await run();
  } catch (error) {
    if (error instanceof ExtensionError) throw error;
    const cause = error instanceof Error && error.cause ? error.cause : error;
    if (cause && typeof cause === "object" && "code" in cause && (cause.code === "55P03" || cause.code === "57014"))
      throw new ExtensionError(503, "Theme storage timed out. Retry later.", "EXTENSION_THEME_STORAGE_TIMEOUT");
    throw error;
  }
}

export function themeRepository(db: DB) {
  // Queue short bursts outside the shared connection pool. A blocked policy read
  // must leave room for the gateway to recheck the original login.
  let available = 2;
  const waiting = new Set<() => void>();
  function acquire() {
    if (available) { available--; return true; }
    return new Promise<boolean>(resolve => {
      const wake = () => { clearTimeout(timer); resolve(true); };
      const timer = setTimeout(() => { waiting.delete(wake); resolve(false); }, 400);
      waiting.add(wake);
    });
  }
  function release() {
    const next = waiting.values().next().value;
    if (next) { waiting.delete(next); next(); }
    else available++;
  }
  async function boundedRead<T>(fn: (tx: DB) => Promise<T>, statements: number, budget = 450, maxStatement = 100): Promise<T | null> {
    // Leave time for rollback and returning the projection before the 500 ms HTTP fallback.
    const deadline = performance.now() + budget;
    if (!await acquire()) return null;
    const remaining = deadline - performance.now();
    if (remaining <= 0) { release(); return null; }
    // Pool acquisition itself can stall. Bound the response, but keep the permit
    // until the transaction actually settles so late checkouts cannot pile up.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async () => {
      return db.transaction(async tx => {
        // After acquiring a connection, bound each statement and lock wait inside the remaining
        // budget so a blocked policy read rolls back cleanly and frees the pool for sign-in checks.
        const timeout = Math.min(maxStatement, Math.floor((deadline - performance.now()) / statements));
        if (timeout < 1) return null;
        await tx.execute(sql`select set_config('lock_timeout', ${String(timeout)}, true), set_config('statement_timeout', ${String(timeout)}, true)`);
        return fn(tx);
      }, { isolationLevel: "repeatable read", accessMode: "read only" });
    };
    try {
      return await Promise.race([
        read().finally(release),
        new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), remaining); }),
      ]);
    } catch {
      return null;
    } finally { clearTimeout(timer); }
  }
  async function policy(tx: DB): Promise<ThemePolicy> {
    const [row] = await tx.select().from(themePolicy).where(eq(themePolicy.id, 1));
    return row ? { defaultKey: row.defaultKey, allowedKeys: row.allowedKeys, revision: row.revision }
      : { defaultKey: null, allowedKeys: [], revision: 0 };
  }
  return {
    // An inactive or failed theme may still have preferences. Match its installation
    // history in the same snapshot as the policy and count, without fetching assets.
    impact(id: string) {
      return boundedRead(async tx => {
        const [row] = await tx.select({ key: installation.key }).from(installation)
          .innerJoin(artifact, eq(artifact.key, installation.key))
          .where(and(eq(installation.id, id), eq(installation.uninstalled, false), sql`${artifact.manifest} ? 'theme'`)).limit(1);
        if (!row) return undefined;
        const impacts = await themeImpacts(tx, [row.key], await policy(tx));
        return impacts.get(row.key);
      }, 3, 1500, 750);
    },
    account<T>(fn: (tx: DB) => Promise<T>) {
      return boundedRead(fn, 3);
    },
    login<T>(fn: (tx: DB) => Promise<T>) {
      return boundedRead(fn, 2);
    },
    read<T>(fn: (tx: DB) => Promise<T>) {
      return db.transaction(tx => withThemeStorage(tx, () => fn(tx)), { isolationLevel: "repeatable read", accessMode: "read only" });
    },
    write<T>(fn: (tx: DB) => Promise<T>) {
      return db.transaction(tx => withThemeStorage(tx, async () => {
        await tx.execute(selectionLock);
        return fn(tx);
      }));
    },
    policy,
    async savePolicy(tx: DB, policy: ThemePolicy) {
      await tx.insert(themePolicy).values({ id: 1, ...policy })
        .onConflictDoUpdate({ target: themePolicy.id, set: policy });
    },
    async preference(tx: DB, userId: string) {
      const [row] = await tx.select({ key: themePreference.key }).from(themePreference).where(eq(themePreference.userId, userId));
      return row ? row.key ?? builtinForestKey : null;
    },
    async savePreference(tx: DB, userId: string, key: string | null) {
      if (key === null) await tx.delete(themePreference).where(eq(themePreference.userId, userId));
      else {
        const stored = key === builtinForestKey ? null : key;
        await tx.insert(themePreference).values({ userId, key: stored })
          .onConflictDoUpdate({ target: themePreference.userId, set: { key: stored } });
      }
    },
    async clearPreferences(tx: DB, keys: string[]) {
      if (keys.length) await tx.delete(themePreference).where(preferencesFor(keys));
    },
    async auditPolicy(tx: DB, actorId: string, changes: { key: string; action: string }[],
      before: Map<string, ThemeImpact>, next: ThemePolicy) {
      if (!changes.length) return;
      const externalKeys = [...new Set(changes.map(change => change.key).filter(key => key !== builtinForestKey))];
      const rows = externalKeys.length
        ? await tx.select({ key: installation.key, id: installation.id, digest: installation.running })
          .from(installation).where(inArray(installation.key, externalKeys))
        : [];
      const installs = new Map(rows.map(row => [row.key, row]));
      await tx.insert(extensionEvent).values(changes.map(({ key, action }) => {
        const row = installs.get(key);
        const prior = before.get(key)!;
        const allowed = next.allowedKeys.includes(key);
        const after = { revision: next.revision, isDefault: next.defaultKey === key, allowed, selections: allowed ? prior.selections : 0 };
        return { installationId: row?.id, digest: row?.digest, actorId, action, details: { theme: { key, before: prior, after } } };
      }));
    },
  };
}

/** Called under the selection lock in the same transaction that disables the installation. */
export async function revokeTheme(tx: DB, key: string, actorId: string, confirmed: ThemeConfirmation | undefined) {
  const repo = themeRepository(tx);
  const policy = await repo.policy(tx);
  if (confirmed?.revision !== policy.revision)
    throw new ExtensionError(409, "Theme policy changed. Refresh and retry.", "EXTENSION_STATE_CHANGED");
  const before = await themeImpacts(tx, [key], policy);
  // Preference writes share the selection lock but do not advance the policy revision.
  if (confirmed.selections !== before.get(key)?.selections)
    throw new ExtensionError(409, "Theme usage changed. Refresh and retry.", "EXTENSION_STATE_CHANGED");
  const isDefault = policy.defaultKey === key;
  const isAllowed = policy.allowedKeys.includes(key);
  await repo.clearPreferences(tx, [key]);
  if (!isDefault && !isAllowed) return;
  const next = {
    defaultKey: isDefault ? null : policy.defaultKey,
    allowedKeys: policy.allowedKeys.filter(allowed => allowed !== key),
    revision: policy.revision + 1,
  };
  await repo.savePolicy(tx, next);
  await repo.auditPolicy(tx, actorId, [{ key, action: "theme-policy-revoked" }], before, next);
}
