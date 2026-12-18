import { PublicationError, type ResourceScope } from "@mothership/publications";
import type { SystemPublication } from "@mothership/publications/contracts";
import type { ResourceDefinition } from "../../contracts";
import type { ExtensionResourceDependencies } from "../types";
import { formValues, installationReaders, managementStore, resolve, typeOf } from "./management";

type Row = SystemPublication<ResourceDefinition, Date>;
type Connection = ExtensionResourceDependencies["db"];

function project({ resource, version }: Row) {
  const { title, type, description, inputs } = version.definition;
  return { resource, version: { ...version, definition: { title, type, description, inputs } } };
}

/** Owns type binding and runtime access without granting an installation access to publication storage. */
export function createResourceService(deps: ExtensionResourceDependencies) {
  const { registry, authorizeAgent } = deps;
  const store = managementStore(deps);

  async function active(row: Row | null, connection?: Connection) {
    return row && resolve(await registry(connection), row.version.definition) ? row : null;
  }
  async function authorize(scope: ResourceScope, versionId: string, agentVersionId: string | null, resourceId?: string) {
    const types = await registry();
    const row = await store.visible(scope, versionId);
    if (!row || (resourceId && row.resource.id !== resourceId) ||
      (agentVersionId ? !await authorizeAgent(scope, agentVersionId, versionId) : row.resource.currentVersionId !== versionId))
      throw new PublicationError(404, "资源版本不可用", "EXTENSION_RESOURCE_VERSION_MISSING");
    const type = resolve(types, row.version.definition);
    if (!type) throw new PublicationError(404, "资源扩展不可用", "EXTENSION_RESOURCE_UNAVAILABLE");
    return { row, type };
  }

  /** Direct forms and MCP share the exact version, validated invocation, timeout and final authorization. */
  async function execute(check: () => ReturnType<typeof authorize>, input: unknown, signal: AbortSignal, tool?: string) {
    const { row, type } = await check();
    const { inputs, values } = row.version.definition;
    if (tool !== undefined && tool !== type.tool) throw new PublicationError(422, "工具名称无效", "EXTENSION_RESOURCE_TOOL_INVALID");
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
    } catch { throw new PublicationError(503, "资源调用失败", "EXTENSION_RESOURCE_CALL_FAILED"); }
    const latest = await check();
    if (latest.type.generation !== type.generation || deadline.aborted) throw new PublicationError(404, "资源已发生变化", "EXTENSION_RESOURCE_CHANGED");
    return { text };
  }

  return {
    store,
    ...installationReaders(deps),
    types: async (actor: Parameters<typeof store.list>[0]) => (await registry(undefined, actor)).map(typeOf),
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
