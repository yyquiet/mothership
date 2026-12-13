import { createSystemPublications, PublicationError, type ResourceScope } from "@mothership/publications";
import type { SystemPublication, SystemResourceEntry } from "@mothership/publications/contracts";
import type { ResourceDefinition, ResourceDraft, ResourceType } from "../../contracts";
import type { ExtensionResourceDependencies, ResourceRegistration } from "../types";
import { isDeepStrictEqual } from "node:util";

type Row = SystemPublication<ResourceDefinition, Date>;
type Connection = ExtensionResourceDependencies["db"];

function typeOf({ packageKey, key, installationId, generation, title, protocol, tool, description, inputs, fields }: ResourceRegistration): ResourceType {
  return { type: packageKey + "." + key, key, installationId, generation, title, protocol, tool, description, inputs, fields };
}

/** An installation can upgrade its implementation only while the immutable tool contract still matches. */
function resolve(types: readonly ResourceRegistration[], definition: ResourceDefinition) {
  return types.find(type => type.installationId === definition.installationId && type.packageKey + "." + type.key === definition.type &&
    type.protocol === definition.protocol && type.tool === definition.tool &&
    isDeepStrictEqual(type.fields, definition.fields) && isDeepStrictEqual(type.inputs, definition.inputs));
}

function formValues(value: unknown, fields: Record<string, string>, maxLength: number) {
  const entries = value && typeof value === "object" && !Array.isArray(value) ? Object.entries(value) : null;
  if (!entries || entries.length !== Object.keys(fields).length || entries.some(([key, item]) =>
    !Object.hasOwn(fields, key) || typeof item !== "string" || !item.trim() || item.length > maxLength || item.includes("\0"))) {
    throw new PublicationError(422, "请按当前资源表单填写全部字段");
  }
  return Object.fromEntries(entries) as Record<string, string>;
}

function project({ resource, version }: Row) {
  const { title, type, description, inputs } = version.definition;
  return { resource, version: { ...version, definition: { title, type, description, inputs } } };
}

/** Owns type binding and runtime access without granting an installation access to publication storage. */
export function createResourceService({ registry, db, identity, authorizeAgent }: ExtensionResourceDependencies) {
  const store = createSystemPublications<ResourceDraft, ResourceDefinition>({
    db, identity, kind: "extensionResource",
    async prepareDraft(input, { entry, connection }) {
      const owner = entry?.draft?.definition ?? entry?.versions[0]?.definition;
      if (owner && (owner.type !== input.type || owner.installationId !== input.installationId))
        throw new PublicationError(409, "资源类型和所属扩展不可更改");
      const type = (await registry(connection)).find(row => row.installationId === input.installationId && row.packageKey + "." + row.key === input.type);
      if (!type) throw new PublicationError(422, "资源类型不可用");
      if (input.generation !== type.generation) throw new PublicationError(409, "扩展已更新，请刷新后重试");
      return { ...typeOf(type), values: formValues(input.values, type.fields, 8192) };
    },
    async preparePublish(input, { connection }) {
      // The shared draft schema accepts the form only. prepareDraft added the trusted snapshot at save time.
      const frozen = input as ResourceDefinition;
      if (!resolve(await registry(connection), frozen)) throw new PublicationError(409, "扩展不可用或协议已改变，请重新编辑草稿");
      return frozen;
    },
    async copyVersionToDraft({ connection }, source) {
      const type = resolve(await registry(connection), source.definition);
      if (!type) throw new PublicationError(409, "该版本的扩展不可用或不兼容");
      return { ...source.definition, generation: type.generation };
    },
    async validateOrganizations({ operation, entry, connection, versions, versionId, organizationIds, userIds }) {
      if (!entry || operation === "publish") return;
      // Revoking grants must remain possible when the owner is stopped or missing.
      if (operation === "organizations" &&
        (entry.organizationIds === null || organizationIds?.every(id => entry.organizationIds?.includes(id))) &&
        userIds?.every(id => entry.userIds?.includes(id))) return;
      const selected = versions.find(row => row.id === (versionId ?? entry.currentVersionId));
      if (selected && !resolve(await registry(connection), selected.definition)) throw new PublicationError(409, "扩展不可用或协议不兼容");
    },
  });

  function markAvailability(entry: SystemResourceEntry<ResourceDraft, ResourceDefinition, Date>, types: readonly ResourceRegistration[]) {
    return { ...entry, versions: entry.versions.map(row => ({ ...row,
      definition: { ...row.definition, available: !!resolve(types, row.definition) } })) };
  }
  async function active(row: Row | null, connection?: Connection) {
    return row && resolve(await registry(connection), row.version.definition) ? row : null;
  }
  async function authorize(scope: ResourceScope, versionId: string, agentVersionId: string | null, resourceId?: string) {
    const types = await registry();
    const row = await store.visible(scope, versionId);
    if (!row || (resourceId && row.resource.id !== resourceId) ||
      (agentVersionId ? !await authorizeAgent(scope, agentVersionId, versionId) : row.resource.currentVersionId !== versionId))
      throw new PublicationError(404, "资源版本不可用");
    const type = resolve(types, row.version.definition);
    if (!type) throw new PublicationError(404, "资源扩展不可用");
    return { row, type };
  }

  /** Direct forms and MCP share the exact version, validated invocation, timeout and final authorization. */
  async function execute(check: () => ReturnType<typeof authorize>, input: unknown, signal: AbortSignal, tool?: string) {
    const { row, type } = await check();
    const { inputs, values } = row.version.definition;
    if (tool !== undefined && tool !== type.tool) throw new PublicationError(422, "工具名称无效");
    const args = formValues(input, inputs, 2048);
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
    let text: string;
    try {
      deadline.throwIfAborted();
      text = await Promise.race([
        type.run({ definition: { ...values }, input: args, signal: deadline }),
        new Promise<never>((_, reject) => deadline.addEventListener("abort", () => reject(deadline.reason), { once: true })),
      ]);
      if (typeof text !== "string" || text.length > 65_536) throw new Error();
    } catch { throw new PublicationError(503, "资源调用失败"); }
    const latest = await check();
    if (latest.type.generation !== type.generation || deadline.aborted) throw new PublicationError(404, "资源已发生变化");
    return { text };
  }

  return {
    store: { ...store,
      async list(...args: Parameters<typeof store.list>) {
        const rows = await store.list(...args);
        const types = await registry(args[1]);
        return rows.map(row => markAvailability(row, types));
      },
      async get(...args: Parameters<typeof store.get>) {
        const row = await store.get(...args);
        return row && markAvailability(row, await registry(args[2]));
      },
    },
    types: async () => (await registry()).map(typeOf),
    currentVersion: async (id: string, connection?: Connection) => active(await store.currentVersion(id, connection), connection),
    publishedVersion: async (id: string, connection?: Connection) => active(await store.publishedVersion(id, connection), connection),
    async visible(scope: ResourceScope, id: string) {
      const row = await active(await store.visible(scope, id));
      return row && project(row);
    },
    async current(scope: ResourceScope) {
      const rows = await store.current(scope);
      if (!rows.length) return [];
      const types = await registry();
      return rows.filter(row => resolve(types, row.version.definition)).map(project);
    },
    authorize,
    execute,
    run(scope: ResourceScope, id: string, versionId: string, input: unknown, signal: AbortSignal) {
      return execute(() => authorize(scope, versionId, null, id), input, signal);
    },
  };
}
