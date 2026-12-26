import type { ThemeContribution } from "@mothership/console-sdk";
import type { Brand } from "@mothership/ui/brand";
import type { PostgresJsDatabase as DB } from "drizzle-orm/postgres-js";
import { z } from "zod";
import { requireThemeManager, themeImpacts, themeRepository, type ThemePolicy } from "../repositories/themes";
import { builtinForestKey } from "../../contracts";
import { ExtensionError, type Dependencies } from "../types";

type Target = keyof NonNullable<ThemeContribution["targets"]>;
export type ActiveTheme = { key: string; name: string; digest: string; theme: ThemeContribution };
type ThemeSource = { hasLive(target?: Target): boolean; active(db: DB): Promise<ActiveTheme[]> };

const keySchema = z.string().min(1).max(256);
const preferenceSchema = z.strictObject({ key: keySchema.nullable() });
const policySchema = z.strictObject({
  defaultKey: keySchema.nullable(),
  allowedKeys: z.array(keySchema),
  revision: z.int().nonnegative(),
});
const invalidPreference = () => new ExtensionError(422, "Invalid or unavailable theme selection.", "EXTENSION_THEME_SELECTION_INVALID");
const invalidPolicy = () => new ExtensionError(422, "Invalid or unavailable theme policy.", "EXTENSION_THEME_POLICY_INVALID");
const choice = ({ key, name }: Pick<ActiveTheme, "key" | "name">) => ({ key, name });
// A null projection uses the local Forest declaration with the current deployment brand.
const forest = { key: builtinForestKey, name: "Forest", theme: null };

function resolveTheme(active: ActiveTheme[], policy: ThemePolicy, preference: string | null) {
  const allowed = new Set(policy.allowedKeys);
  const choices = [forest, ...active].filter(entry => allowed.has(entry.key));
  const selected = choices.find(entry => entry.key === preference);
  const fallback = active.find(entry => entry.key === policy.defaultKey);
  const current = selected ?? fallback;
  return {
    defaultKey: fallback?.key ?? null,
    selectedKey: selected?.key ?? null,
    // Keep the unavailable key private and never use it for the workbench projection.
    ...(preference && allowed.has(preference) && !selected ? { preferenceUnavailable: true } : {}),
    choices: choices.map(choice),
    ...(current?.theme ? { digest: current.digest } : {}),
    theme: current?.theme ?? null,
  };
}

export function memberTheme(active: ActiveTheme[], policy: ThemePolicy, preference: string | null, knownDigest?: string) {
  const resolved = resolveTheme(active, policy, preference);
  // The client hint cannot select an artifact. Only the freshly resolved live digest can match.
  if (resolved.digest && resolved.digest === knownDigest)
    return { ...resolved, theme: null, unchanged: true as const };
  return resolved;
}

export function loginProjection(theme: ThemeContribution | undefined): ThemeContribution | null {
  if (theme?.targets?.login !== true) return null;
  const { themeApiVersion, light, dark, metrics } = theme;
  return { themeApiVersion, light, dark, metrics };
}

export function workbenchProjection(theme: ThemeContribution | null): ThemeContribution | null {
  if (theme?.targets?.workbench !== true) return null;
  const { assets, ...contribution } = theme;
  return { ...contribution, ...(assets?.scene ? { assets: { scene: assets.scene } } : {}) };
}

export function themeService(db: DB, source: ThemeSource, check?: Dependencies["identity"]["activePlatformPermission"]) {
  const repo = themeRepository(db);
  let pendingLogin: Promise<ThemeContribution | null> | undefined;

  async function memberInputs(tx: DB, userId: string, load?: ThemeSource["active"]) {
    const active = await (load ? load(tx) : source.active(tx));
    const policy = await repo.policy(tx);
    const preference = policy.allowedKeys.length ? await repo.preference(tx, userId) : null;
    return [active, policy, preference] as const;
  }

  return {
    // Share the same two permits as member and login reads, without querying theme policy.
    brand(load: (tx: DB) => Promise<Brand | null>) {
      return repo.account(load);
    },
    async member(userId: string, knownDigest?: string) {
      const inputs = await repo.account(tx => memberInputs(tx, userId));
      // A failed refresh must not offer stale choices or change the stored preference.
      return inputs ? memberTheme(...inputs, knownDigest) : { defaultKey: null, selectedKey: null, choices: [], theme: null };
    },
    invalidateLogin() { pendingLogin = undefined; },
    async login() {
      if (!source.hasLive("login")) return null;
      // Coalesce concurrent unauthenticated /login requests behind one bounded read so
      // a policy table lock or request burst can never exhaust the shared DB pool.
      if (pendingLogin) return pendingLogin;
      const read = repo.login(async tx => {
        const active = await source.active(tx);
        if (!active.some(entry => entry.theme.targets?.login === true)) return null;
        const { defaultKey } = await repo.policy(tx);
        return loginProjection(active.find(entry => entry.key === defaultKey)?.theme);
      }).finally(() => {
        if (pendingLogin === read) pendingLogin = undefined;
      });
      pendingLogin = read;
      return read;
    },
    async workbench(userId: string, load?: ThemeSource["active"]): Promise<(ThemeContribution & { themeKey: string; digest?: string }) | null> {
      if (!load && !source.hasLive("workbench")) return null;
      const result = await repo.account(async tx => resolveTheme(...await memberInputs(tx, userId, load)));
      if (!result) return null;
      const projection = workbenchProjection(result.theme);
      const themeKey = result.selectedKey ?? result.defaultKey;
      return projection && themeKey ? { ...projection, themeKey, digest: result.digest } : null;
    },
    async select(userId: string, input: unknown) {
      const result = preferenceSchema.safeParse(input);
      if (!result.success) throw invalidPreference();
      const { key } = result.data;
      return repo.write(async tx => {
        if (key !== null) {
          if (!(await repo.policy(tx)).allowedKeys.includes(key)) throw invalidPreference();
          if (key !== builtinForestKey && !(await source.active(tx)).some(entry => entry.key === key)) throw invalidPreference();
        }
        await repo.savePreference(tx, userId, key);
        return { success: true };
      });
    },
    policy() {
      return repo.read(async tx => {
        const active = await source.active(tx);
        const policy = await repo.policy(tx);
        // A failed cold start must not turn a different policy edit into an implicit revocation.
        return { ...policy, choices: [forest, ...active].map(choice) };
      });
    },
    async configure(actorId: string, input: unknown) {
      const result = policySchema.safeParse(input);
      if (!result.success) throw invalidPolicy();
      const { defaultKey, allowedKeys, revision } = result.data;
      const allowed = new Set(allowedKeys);
      if (allowed.size !== allowedKeys.length) throw invalidPolicy();
      const saved = await repo.write(async tx => {
        await requireThemeManager(tx, actorId, check);
        const previous = await repo.policy(tx);
        if (revision !== previous.revision)
          throw new ExtensionError(409, "Extension state changed. Refresh and retry.", "EXTENSION_STATE_CHANGED");
        const active = new Set((await source.active(tx)).map(entry => entry.key));
        const alreadyAllowed = new Set(previous.allowedKeys);
        if ((defaultKey !== null && defaultKey !== previous.defaultKey && !active.has(defaultKey)) ||
          allowedKeys.some(key => key !== builtinForestKey && !active.has(key) && !alreadyAllowed.has(key))) throw invalidPolicy();

        const removed = previous.allowedKeys.filter(key => !allowed.has(key));
        const changes = [
          ...removed.map(key => ({ key, action: "theme-disallow" })),
          ...allowedKeys.filter(key => !alreadyAllowed.has(key)).map(key => ({ key, action: "theme-allow" })),
        ];
        if (previous.defaultKey !== defaultKey) {
          if (previous.defaultKey !== null) changes.push({ key: previous.defaultKey, action: "theme-default-cleared" });
          if (defaultKey !== null) changes.push({ key: defaultKey, action: "theme-default" });
        }
        if (changes.length) {
          const next = { defaultKey, allowedKeys: [...allowedKeys].sort(), revision: revision + 1 };
          const before = await themeImpacts(tx, changes.map(change => change.key), previous);
          await repo.savePolicy(tx, next);
          await repo.clearPreferences(tx, removed);
          await repo.auditPolicy(tx, actorId, changes, before, next);
        }
        return { success: true };
      });
      pendingLogin = undefined;
      return saved;
    },
  };
}
