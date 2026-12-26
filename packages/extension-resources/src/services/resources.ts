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

  async function active(row: Row | null, connection?: Connection, mode?: "invocation") {
    return row && resolve(await registry(connection, undefined, mode), row.version.definition) ? row : null;
  }
  async function authorize(scope: ResourceScope, versionId: string, agentVersionId: string | null, resourceId?: string) {
    const types = await registry(undefined, undefined, "invocation");
    const publication = await store.visibleWithActor(scope, versionId);
    if (!publication || (resourceId && publication.row.resource.id !== resourceId) ||
      (agentVersionId ? !await authorizeAgent(scope, agentVersionId, versionId) : publication.row.resource.currentVersionId !== versionId))
      throw new PublicationError(404, "资源版本不可用", "EXTENSION_RESOURCE_VERSION_MISSING");
    const { row } = publication;
    const type = resolve(types, row.version.definition);
    if (!type) throw new PublicationError(404, "资源扩展不可用", "EXTENSION_RESOURCE_UNAVAILABLE");
    return { row, type, actorId: publication.userId };
  }

  /** Direct forms and MCP share the exact version, validated invocation, timeout and final authorization. */
  async function execute(check: () => ReturnType<typeof authorize>, input: unknown, signal: AbortSignal, requestId: string, tool?: string,
    workspace?: { binding: string; versionId: string }) {
    async function available() {
      const result = await check();
      if (result.type.recordUnavailable) {
        await result.type.recordUnavailable(result.actorId, requestId);
        throw new PublicationError(404, "资源扩展不可用", "EXTENSION_RESOURCE_UNAVAILABLE");
      }
      return result;
    }
    const { row, type, actorId } = await available();
    const { inputs, values } = row.version.definition;
    if (tool !== undefined && tool !== type.tool) throw new PublicationError(422, "工具名称无效", "EXTENSION_RESOURCE_TOOL_INVALID");
    const args = formValues(input, inputs, 2048);
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
    async function recheck() {
      deadline.throwIfAborted();
      const latest = await available();
      if (latest.actorId !== actorId || latest.type.generation !== type.generation || deadline.aborted)
        throw new PublicationError(404, "资源已发生变化", "EXTENSION_RESOURCE_CHANGED");
    }
    async function dispatch() {
      deadline.throwIfAborted();
      const text = await type.run({ definition: { ...values }, input: args, signal: deadline, actorId, requestId, authorize: recheck, workspace });
      if (typeof text !== "string" || text.length > 65_536) throw new Error();
      await recheck();
      return { text };
    }
    const abort = Promise.withResolvers<never>();
    const stop = () => abort.reject(deadline.reason);
    deadline.addEventListener("abort", stop, { once: true });
    try {
      return await Promise.race([dispatch(), abort.promise]);
    } catch (error) {
      if (error instanceof PublicationError) throw error;
      throw new PublicationError(503, "资源调用失败", "EXTENSION_RESOURCE_CALL_FAILED");
    } finally { deadline.removeEventListener("abort", stop); }
  }

  return {
    store,
    ...installationReaders(deps),
    types: async (actor: Parameters<typeof store.list>[0]) => (await registry(undefined, actor)).map(typeOf),
    currentVersion: async (id: string, connection?: Connection) => active(await store.currentVersion(id, connection), connection),
    publishedVersion: async (id: string, connection?: Connection) => active(await store.publishedVersion(id, connection), connection),
    async visible(scope: ResourceScope, id: string, mode?: "invocation") {
      const row = await active(await store.visible(scope, id), undefined, mode);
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
    run(scope: ResourceScope, id: string, versionId: string, input: unknown, signal: AbortSignal, requestId: string) {
      return execute(() => authorize(scope, versionId, null, id), input, signal, requestId);
    },
  };
}
