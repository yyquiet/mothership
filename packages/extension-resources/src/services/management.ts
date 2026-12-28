import { isDeepStrictEqual } from "node:util";
import { can } from "@mothership/authorization";
import { createSystemPublications, PublicationError, type SystemPublicationContext } from "@mothership/publications";
import { referenceLabel, type SystemResourceEntry } from "@mothership/publications/contracts";
import type { ResourceDefinition, ResourceDraft, ResourceProtocol, ResourceType } from "../../contracts";
import type { ExtensionResourceDependencies, ResourceRegistration } from "../types";

type Actor = SystemPublicationContext<unknown>["actor"];
type Connection = ExtensionResourceDependencies["db"];
type Entry = SystemResourceEntry<ResourceDraft, ResourceDefinition, Date>;
type Selection = { type: string; generation?: string; installationId?: string };

function snapshot({ packageKey, key, installationId, generation, title, protocol, tool, description, inputs, fields, storage }: ResourceRegistration) {
  return { type: packageKey + "." + key, key, installationId, generation, title, protocol, tool, description, inputs, fields, ...(storage && { storage }) };
}

/** Keep presentation metadata out of immutable releases and never expose the server handler. */
export function typeOf(registration: ResourceRegistration): ResourceType {
  const { group, icon, order, pageKey, groups } = registration;
  return { ...snapshot(registration), group, icon, order, pageKey, groups };
}

/** Published tools keep their own business contract. Only the binding and file scope belong to the host. */
export function resolve(types: readonly ResourceRegistration[], definition: ResourceDefinition) {
  return types.find(type => type.installationId === definition.installationId && type.packageKey + "." + type.key === definition.type &&
    type.key === definition.key && isDeepStrictEqual(type.storage, definition.storage));
}

function editable(types: readonly ResourceRegistration[], definition: ResourceDefinition) {
  const type = resolve(types, definition);
  const sameKeys = (a: object, b: object) => isDeepStrictEqual(Object.keys(a).sort(), Object.keys(b).sort());
  return type && type.protocol === definition.protocol && type.tool === definition.tool &&
    sameKeys(type.fields, definition.fields) && sameKeys(type.inputs, definition.inputs) ? type : undefined;
}

/** Both template fields and runtime arguments must exactly match the trusted declaration. */
export function formValues(value: unknown, fields: Record<string, string>, maxLength: number) {
  const entries = value && typeof value === "object" && !Array.isArray(value) ? Object.entries(value) : null;
  if (!entries || entries.length !== Object.keys(fields).length || entries.some(([key, item]) =>
    !Object.hasOwn(fields, key) || typeof item !== "string" || !item.trim() || item.length > maxLength || item.includes("\0"))) {
    throw new PublicationError(422, "请按当前资源表单填写全部字段", "EXTENSION_RESOURCE_FIELDS_INVALID");
  }
  return Object.fromEntries(entries) as Record<string, string>;
}

function owner(entry: Entry) {
  return entry.draft?.definition ?? entry.versions[0]?.definition;
}

/** Filter both collection and single-object operations, including shared grant and history endpoints. */
export function managementStore({ registry, db, identity }: ExtensionResourceDependencies, selection?: Selection) {
  async function registrations(actor: Actor, connection?: Connection) {
    const types = await registry(connection, actor);
    if (!selection) return types;
    const active = types.find(item => item.packageKey + "." + item.key === selection.type);
    if (!active || selection.installationId && active.installationId !== selection.installationId)
      throw new PublicationError(404, "资源类型不可用", "EXTENSION_RESOURCE_TYPE_MISSING");
    if (selection.generation && active.generation !== selection.generation)
      throw new PublicationError(409, "扩展已更新，请刷新后重试", "EXTENSION_RESOURCE_STALE");
    return [active];
  }

  function matching(types: readonly ResourceRegistration[], definition: ResourceDraft) {
    return types.find(row => row.installationId === definition.installationId && row.packageKey + "." + row.key === definition.type);
  }

  const store = createSystemPublications<ResourceDraft, ResourceDefinition>({
    db, identity, kind: "extensionResource",
    async authorizeWrite(actor, entry, connection) {
      const binding = owner(entry);
      const types = await registrations(actor, connection);
      if (!binding || !matching(types, binding)) {
        if (selection) throw new PublicationError(404, "找不到该类型的资源", "EXTENSION_RESOURCE_MISSING");
        throw new PublicationError(409, "资源类型不可用或所属扩展已改变", "EXTENSION_RESOURCE_OWNER_CHANGED");
      }
    },
    async prepareDraft(input, { actor, entry, connection }) {
      const binding = entry && owner(entry);
      if (binding && (binding.type !== input.type || binding.installationId !== input.installationId))
        throw new PublicationError(409, "资源类型和所属扩展不可更改", "EXTENSION_RESOURCE_OWNER_FIXED");
      const type = matching(await registrations(actor, connection), input);
      if (!type) throw new PublicationError(422, "资源类型不可用", "EXTENSION_RESOURCE_TYPE_MISSING");
      if (input.generation !== type.generation || (type.canSaveDraft && !await type.canSaveDraft(connection)))
        throw new PublicationError(409, "扩展已更新，请刷新后重试", "EXTENSION_RESOURCE_STALE");
      if (binding && !isDeepStrictEqual("storage" in binding ? binding.storage : undefined, type.storage))
        throw new PublicationError(409, "Resource storage cannot change.", "EXTENSION_RESOURCE_INCOMPATIBLE");
      return { ...snapshot(type), values: formValues(input.values, type.fields, 8192) };
    },
    async preparePublish(input, { actor, connection }) {
      // The shared draft schema accepts the form only. prepareDraft added the trusted snapshot at save time.
      const frozen = input as ResourceDefinition;
      if (!editable(await registrations(actor, connection), frozen)) throw new PublicationError(409, "扩展不可用或协议已改变，请重新编辑草稿", "EXTENSION_RESOURCE_EDIT_REQUIRED");
      return frozen;
    },
    async copyVersionToDraft({ actor, connection }, source) {
      const type = editable(await registrations(actor, connection), source.definition);
      if (!type) throw new PublicationError(409, "该版本的扩展不可用或不兼容", "EXTENSION_RESOURCE_INCOMPATIBLE");
      return { ...source.definition, generation: type.generation };
    },
    async validateOrganizations({ actor, operation, entry, connection, versions, versionId, organizationIds, userIds }) {
      if (!entry || operation === "publish") return;
      // A protocol change must not prevent narrowing existing grants.
      if (operation === "organizations" &&
        (entry.organizationIds === null || organizationIds?.every(id => entry.organizationIds?.includes(id))) &&
        userIds?.every(id => entry.userIds?.includes(id))) return;
      const selected = versions.find(row => row.id === (versionId ?? entry.currentVersionId));
      if (selected && !resolve(await registrations(actor, connection), selected.definition))
        throw new PublicationError(409, "扩展不可用或协议不兼容", "EXTENSION_RESOURCE_INCOMPATIBLE");
    },
  });

  function visible(entry: Entry, types: readonly ResourceRegistration[]) {
    const binding = owner(entry);
    if (!binding || !types.some(item => item.packageKey + "." + item.key === binding.type)) return null;
    // Legacy dependency readers need to distinguish a broken installation binding from a missing version.
    if (selection && !matching(types, binding)) return null;
    return { ...entry, versions: entry.versions.map(row => ({ ...row,
      definition: { ...row.definition, available: !!resolve(types, row.definition) } })) };
  }

  async function get(actor: Actor, id: string, connection?: Connection) {
    const entry = await store.get(actor, id, connection);
    const selected = entry && visible(entry, await registrations(actor, connection));
    if (!selected) throw new PublicationError(404, "找不到该类型的资源", "EXTENSION_RESOURCE_MISSING");
    return selected;
  }

  return {
    ...store,
    get,
    async list(actor: Actor, connection?: Connection) {
      const rows = await store.list(actor, connection);
      const types = await registrations(actor, connection);
      return rows.flatMap(entry => visible(entry, types) ?? []);
    },
    async history(actor: Actor, id: string) {
      await get(actor, id);
      return store.history(actor, id);
    },
  };
}

/** Inspect retained metadata without loading the extension or returning template content. */
export function installationReaders({ db, identity, dependencyReferences }: ExtensionResourceDependencies) {
  const retained = createSystemPublications<ResourceDefinition>({ db, identity, kind: "extensionResource" });
  return {
    /** Storage checks include withdrawn versions and unpublished drafts. */
    async protocols(installationId: string, connection?: Connection): Promise<ResourceProtocol[]> {
      const result: ResourceProtocol[] = [];
      for (const item of await retained.storedDefinitions(connection)) {
        if (item.installationId !== installationId) continue;
        const { key, storage } = item;
        const contract = { key, ...(storage && { storage }) };
        if (!result.some(row => isDeepStrictEqual(row, contract))) result.push(contract);
      }
      return result;
    },
    /** Unknown impact stays distinct from a verified empty set for destructive confirmations. */
    async impact(actor: Actor, installationId: string, connection?: Connection) {
      if (!can(actor, "extensionResource.read")) return { resources: null, versions: null, grants: null, references: null };
      const entries = (await retained.list(actor, connection)).filter(row => owner(row)?.installationId === installationId);
      const versions = entries.flatMap(row => row.versions.map(version => version.id));
      const grants = entries.reduce((sum, row) => sum + (row.organizationIds?.length ?? 1) + (row.userIds?.length ?? 0), 0);
      const references = !versions.length ? [] : can(actor, "agent.read") && dependencyReferences
        ? await dependencyReferences(actor, versions, connection) : null;
      return { resources: entries.length, versions: versions.length, grants, references: references?.length ?? null,
        referenceLabels: references?.map(reference => referenceLabel(reference).label) };
    },
  };
}
