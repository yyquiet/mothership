import { can } from "@mothership/authorization";
import { ObjectStoreError } from "@mothership/oss";
import { isDeepStrictEqual } from "node:util";
import { Context } from "@deepseek-ai/cordis";
import type { Activate, Contribution } from "@mothership/console-sdk/server";
import type { ResourceRegistry } from "@mothership/extension-resources";
import type { Provider } from "@mothership/scheduler";
import type { CatalogItem } from "../../contracts";
import { installations, type Row } from "../repositories/installations";
import { ExtensionError, type Dependencies, type ExtensionActor } from "../types";
import { loadError, activationFailure, loadFailure, type LoadFailure } from "../errors";
import { readArchive } from "./archive";
import { storageFor } from "./storage";
import { configuration } from "../configuration";
import { canConfigure, settings, permitted, invoke, organizationEntry, modelAccess } from "./operations";
import type { ConfigScope } from "@mothership/console-sdk";
import { management } from "./management";

type Archive = Awaited<ReturnType<typeof readArchive>>;
type Live = Archive & {
  generation: string;
  id: string;
  contribution: Contribution;
  abort: AbortController;
};
function matches(keys: { key: string }[], handlers: Record<string, unknown> = {}) {
  return (
    keys.length === Object.keys(handlers).length &&
    keys.every((k) => Object.hasOwn(handlers, k.key) && typeof handlers[k.key] === "function")
  );
}

/** Each package owns one Cordis fiber. Failed activations never publish partial contributions. */
async function activateLive(context: Context, row: Row, archive: Archive, generation: string): Promise<Live> {
  let contribution: Contribution | undefined;
  let timedOut = false;
  async function load(): Promise<Contribution> {
    const module: { activate: Activate } | undefined = archive.server
      ? await import("data:text/javascript;base64," + Buffer.from(archive.server + "\n// " + generation).toString("base64"))
      : undefined;
    return module ? module.activate({ installationId: row.id }) : {};
  }
  const fiber = await context.plugin({
    name: row.key,
    async apply(ctx) {
      // A pending asynchronous initializer must not block login and the recovery UI.
      const pending = load();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const api = await Promise.race([
          pending,
          new Promise<null>((resolve) => {
            timer = setTimeout(() => { timedOut = true; resolve(null); }, 10_000);
          }),
        ]);
        if (api === null) {
          void pending.then((late) => late?.dispose?.()).catch(() => {});
          return;
        }
        ctx.effect(() => async () => {
          try {
            await api?.dispose?.();
          } catch {
            console.warn("Extension cleanup failed: %s", row.key);
          }
        });
        if (api && matches(archive.manifest.operations, api.handlers) && matches(archive.manifest.resources, api.resources) &&
            matches(archive.manifest.schedules ?? [], api.schedules))
          contribution = api;
      } catch {
        /* Third-party errors can include secrets. Only report the stage. */
      } finally {
        clearTimeout(timer);
      }
    },
  });
  if (!contribution) {
    await fiber.dispose();
    if (timedOut) throw loadError(422, "EXTENSION_ACTIVATION_TIMEOUT");
    throw loadError(422, "EXTENSION_ACTIVATION_FAILED");
  }
  return { ...archive, generation, id: row.id, contribution, abort: new AbortController() };
}

/** Stage on boot, atomically switch durable generations and policy sources, then publish. */
export function createRuntime(deps: Dependencies) {
  const repo = installations(deps.db, deps);
  const manage = management(deps, repo);
  const context = new Context();
  const live = new Map<string, Live>();
  let hasOrganizationEntries = false;
  async function start() {
    const rows = await repo.all();
    const failures = new Map<string, LoadFailure>();
    // Validate all selected groups before importing modules. A conflict disables both owners.
    const archives = new Map<string, Archive>();
    for (const row of rows) {
      if (!row.desired) continue;
      if (deps.safe) {
        failures.set(row.id, loadFailure("EXTENSION_SAFE_MODE"));
        continue;
      }
      try {
        const archive = await readArchive(deps.objectStore, row.desired);
        if (row.key !== archive.manifest.key) throw loadError(422, "EXTENSION_KEY_MISMATCH");
        archives.set(row.id, archive);
      } catch (error) {
        failures.set(row.id, error instanceof ObjectStoreError && error.code === "missing"
          ? loadFailure("EXTENSION_ARCHIVE_MISSING") : activationFailure(error, "EXTENSION_ARCHIVE_READ_FAILED"));
      }
    }
    type Group = NonNullable<Archive["manifest"]["groups"]>[number];
    const owners = new Map<string, { id: string; group: Group }[]>();
    for (const [id, archive] of archives)
      for (const group of archive.manifest.groups ?? []) {
        const entries = owners.get(group.key) ?? [];
        entries.push({ id, group });
        owners.set(group.key, entries);
      }
    for (const entries of owners.values()) {
      const definition = entries[0]!.group;
      if (entries.some(({ group }) => !isDeepStrictEqual(group, definition))) {
        for (const { id } of entries)
          failures.set(id, loadFailure("EXTENSION_GROUP_CONFLICT", "导航分组冲突 " + definition.key + "，请调整扩展版本"));
      }
    }
    for (const row of rows) {
      const archive = archives.get(row.id);
      if (!archive || failures.has(row.id)) continue;
      try {
        if (archive.manifest.appearance && [...live.values()].some((v) => v.manifest.appearance))
          throw loadError(409, "EXTENSION_BRAND_ACTIVE");
        configuration(deps.secret, row, archive.manifest);
      } catch (error) {
        failures.set(row.id, activationFailure(error, "EXTENSION_CONFIG_DECRYPT_FAILED"));
        continue;
      }
      try {
        live.set(row.id, await activateLive(context, row, archive, crypto.randomUUID()));
        const { pages, slots, operations } = archive.manifest;
        hasOrganizationEntries ||= pages.some(organizationEntry) || slots.some(organizationEntry) || operations.some(organizationEntry) ||
          Object.values(archive.manifest.config).some(field => field.scope === "organization");
      } catch (error) {
        failures.set(row.id, activationFailure(error, "EXTENSION_ACTIVATION_FAILED"));
      }
    }
    await repo.publish(
      rows,
      [...live.values()].map(({ id, digest, generation, manifest }) => ({
        id,
        digest,
        generation,
        directory: manifest.directory,
        knowledgePolicy: manifest.knowledgePolicy,
        name: manifest.key,
        configRevision: rows.find((r) => r.id === id)!.configRevision,
      })),
      failures,
    );
  }
  async function current(db = deps.db) {
    if (!live.size) return [];
    return (await installations(db).all()).flatMap((row) => {
      const item = live.get(row.id);
      return item && row.running === item.digest && row.generation === item.generation ? [{ row, item }] : [];
    });
  }
  async function find(id: string) {
    const match = (await current()).find((v) => v.row.id === id);
    if (!match) throw new ExtensionError(404, "扩展未生效", "EXTENSION_INACTIVE");
    return match;
  }
  const registry: ResourceRegistry = async (db, actor) =>
    (await current(db)).flatMap(({ item }) =>
      item.manifest.resources
        .filter((r) => !actor || !r.pageKey || item.manifest.pages.some((p) => p.key === r.pageKey && permitted(actor, p)))
        .map((r) => ({
          ...r,
          groups: item.manifest.groups?.filter(group => group.key === r.group).map(group => {
            // 纯资源包不进入页面目录，只投影当前分组对应的词条。
            const key = "groups." + group.key;
            const translations = Object.entries(item.manifest.locales ?? {}).filter(([, dict]) => dict[key]);
            return translations.length ? { ...group, locales: Object.fromEntries(
              translations.map(([language, dict]) => [language, { [key]: dict[key] }]),
            ) } : group;
          }),
          installationId: item.id,
          generation: item.generation,
          packageKey: item.manifest.key,
          run: item.contribution.resources![r.key],
        })),
    );
  function project(actor: ExtensionActor, item: Live): CatalogItem {
    const { id, digest, generation, manifest } = item;
    const allow = (entry: Parameters<typeof permitted>[1]) => permitted(actor, entry);
    const pages = manifest.pages.filter(allow).flatMap((page) => {
      const type = manifest.resources.find((r) => r.pageKey === page.key);
      if (!type) return [page];
      return can(actor, "extensionResource.read") ? [{ ...page, resourceType: manifest.key + "." + type.key }] : [];
    });
    const slots = manifest.slots.filter(allow);
    const operations = manifest.operations.filter(allow);
    const configScopes = [...new Set(Object.values(manifest.config).map(field => field.scope))]
      .filter(scope => canConfigure(actor, scope));
    const scoped = pages.some(organizationEntry) || slots.some(organizationEntry) || operations.some(organizationEntry) || configScopes.includes("organization");
    return {
      id,
      digest,
      generation,
      key: manifest.key,
      locales: manifest.locales,
      configScopes,
      organizationId: scoped ? actor.member?.organizationId : undefined,
      directory: manifest.directory && can(actor, "extension.manage"),
      groups: manifest.groups?.filter((group) => pages.some((page) => page.group === group.key)),
      pages,
      slots,
      operations,
    };
  }
  async function scheduleProvider(item: Live, row: Row): Promise<Provider | undefined> {
    const { manifest, id } = item;
    if (!manifest.schedules?.length) return;
    return {
      source: "extension",
      ownerId: id,
      owner: manifest.key,
      version: manifest.version,
      reinstall: await repo.latestReinstall(id),
      tasks: manifest.schedules.map(task => ({
        ...task,
        async execute(context) {
          const currentRow = (await repo.all()).find((entry) => entry.id === id);
          if (!currentRow || !currentRow.desired || currentRow.running !== item.digest || currentRow.generation !== item.generation ||
              live.get(id) !== item) throw new ExtensionError(409, "扩展已停用", "EXTENSION_DISABLED");
          const signal = AbortSignal.any([context.signal, item.abort.signal]);
          signal.throwIfAborted();
          const config = configuration(deps.secret, currentRow, manifest);
          await item.contribution.schedules![task.key]({
            ...context,
            signal,
            installationId: id,
            scheduleKey: task.key,
            config: { read() { signal.throwIfAborted(); return config.read(); } },
            secrets: { get(name) { signal.throwIfAborted(); return config.get(name); } },
            storage: storageFor(deps.objectStore, id, signal, true, manifest, task.storage),
            ...(manifest.capabilities?.models && { models: modelAccess(deps.models, currentRow, signal, manage.retain) }),
          });
        },
      })),
    };
  }

  return {
    start,
    manage,
    repo,
    registry,
    async schedules(): Promise<Provider[]> {
      const providers: Provider[] = [];
      for (const { row, item } of await current()) {
        const provider = await scheduleProvider(item, row);
        if (provider) providers.push(provider);
      }
      return providers;
    },
    hasOrganizationEntries: () => hasOrganizationEntries,
    async close() {
      for (const item of live.values()) item.abort.abort();
      live.clear();
      await manage.drainModels();
      await context.fiber.dispose();
    },
    async hasDirectory() {
      return (await current()).some(({ item }) => item.manifest.directory);
    },
    async appearance() {
      return (await current()).find((v) => v.item.manifest.appearance)?.item.manifest.appearance ?? null;
    },
    async catalog(actor: ExtensionActor) {
      return (await current()).map(({ item }) => project(actor, item)).filter((c) => c.pages.length || c.slots.length);
    },
    async configurationFor(actor: ExtensionActor, request: Request, id: string, scope: ConfigScope) {
      const { row, item } = await find(id);
      if (!row.desired || request.headers.get("X-Mothership-Generation") !== item.generation) throw new ExtensionError(409, "请刷新扩展页面", "EXTENSION_GENERATION_CHANGED");
      const view = project(actor, item);
      if (!view.configScopes?.includes(scope) || !(view.pages.length || view.slots.length || (scope === "platform" && can(actor, "extension.manage"))))
        throw new ExtensionError(403, "没有配置权限", "EXTENSION_CONFIG_ACCESS_DENIED");
      return settings(repo, deps.secret, row, item.manifest, actor, scope);
    },
    async asset(actor: ExtensionActor, id: string, digest: string) {
      const { item } = await find(id);
      const view = project(actor, item);
      if (digest !== item.digest || !item.web) throw new ExtensionError(404, "入口不存在", "EXTENSION_ENTRY_NOT_FOUND");
      if (!(view.pages.length || view.slots.length)) throw new ExtensionError(403, "无页面权限", "PERMISSION_DENIED");
      return new Response(item.web, {
        headers: {
          "Content-Type": "text/javascript; charset=utf-8",
          "Cache-Control": "private, no-store",
          "X-Content-Type-Options": "nosniff",
        },
      });
    },
    async call(actor: ExtensionActor, request: Request, id: string, operation: string, input: unknown,
      stream?: { principal(): Promise<ExtensionActor>; track(signal: AbortSignal): void }) {
      const { row, item } = await find(id);
      if (request.headers.get("X-Mothership-Generation") !== item.generation) throw new ExtensionError(409, "请刷新扩展页面", "EXTENSION_GENERATION_CHANGED");
      return invoke(repo, deps, row, item.manifest, item.contracts, item.contribution, actor, request, operation, input, manage.retain, stream, item.abort.signal);
    },
  };
}
