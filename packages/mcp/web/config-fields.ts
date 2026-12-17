import { MessageError } from "@mothership/ui/i18n";
import type { SystemResourceEntry } from "@mothership/publications/contracts";
import { httpAuthMode, privateMcpField, type McpAuth, type McpConfigInput, type McpConnection, type McpField, type McpFieldEdits, type McpPublishedConfig } from "../contracts";

/** The administrative, credential-free resource used by the editor. */
export type McpEntry = SystemResourceEntry<McpConnection, McpPublishedConfig>;
/** A local field edit, including the presence and removal state of a saved credential. */
export type Row = { name: string; value: string; sensitive: boolean; existing?: boolean; configured?: boolean; remove?: boolean };
/** The three editable collections with per-field sensitivity. */
export type RowKind = "headers" | "query" | "env";
/** Ant Design field values for both transports. */
export type Fields = {
  key: string; name: string; description: string; transport: "http" | "stdio"; url?: string; auth?: McpAuth;
  bearer?: string; clearMissingQuery?: boolean; dropBearer?: boolean; headers?: Row[]; query?: Row[];
  environment?: "default" | "custom"; image?: string; command?: string; args?: string;
  argsSensitive?: boolean; dropArgs?: boolean; env?: Row[];
};

/** Finds the explicit current release, including when withdrawn. */
export function currentMcpVersion(entry: McpEntry) {
  return entry.versions.find(version => version.id === entry.currentVersionId);
}

/** Selects the editable candidate or the current managed release. */
export function configFor(entry?: McpEntry) {
  const version = entry && currentMcpVersion(entry);
  return entry?.draft?.definition ?? (version?.definition.transport === "unconfigured" ? undefined : version?.definition);
}

/** Older records carry key names only and remain write-only. */
function fieldRows(fields?: McpField[], legacy: string[] = []): McpField[] {
  return fields ?? legacy.map(name => ({ name, sensitive: true, configured: true }));
}

function formRows(fields?: McpField[], legacy?: string[]): Row[] {
  // An untouched repeated URL parameter is preserved on the server as a multivalue parameter.
  return Array.from(new Map(fieldRows(fields, legacy).map(row => [row.name, { ...row, value: row.sensitive ? "" : row.value, existing: true }])).values());
}

/** Creates write-only placeholders for saved credentials. */
export function formValues(entry?: McpEntry): Partial<Fields> {
  const config = configFor(entry);
  const resource = { key: entry?.key, name: entry?.draft?.name ?? entry?.name, description: config?.description ?? "",
    transport: "http" as const, environment: "default" as const, auth: "bearer" as const, argsSensitive: false };
  if (config?.transport === "http") return { ...resource, url: config.url, auth: httpAuthMode(config.auth, config.hasBearer, config.headerNames),
    headers: formRows(config.headers, config.headerNames), query: formRows(config.query) };
  if (config?.transport === "stdio") return { ...resource, transport: "stdio", environment: config.environment,
    image: config.image, command: config.command, args: config.args?.join("\n"), argsSensitive: config.argsSensitive ?? config.argumentCount > 0,
    env: formRows(config.env, config.envNames) };
  return resource;
}

function edits(rows: Row[] = []): McpFieldEdits {
  return Object.fromEntries(rows.map(row => [row.name.trim(), row.remove ? null : {
    value: row.value ?? "", sensitive: privateMcpField(row.name) || !!row.sensitive,
  }]));
}

/** Serializes only the active transport, keeping blank private values distinct from removals. */
export function configInput(values: Fields, prior?: McpConnection): McpConfigInput {
  if (values.transport === "http") return { transport: "http", description: values.description, url: values.url, clearMissingQuery: values.clearMissingQuery, auth: values.auth,
    bearer: values.auth !== "bearer" || values.dropBearer ? null : values.bearer, headers: edits(values.headers), query: edits(values.query) };
  const preserve = prior?.transport === "stdio" && prior.argsSensitive !== false && prior.argumentCount > 0;
  if (!values.argsSensitive && preserve && !values.args && !values.dropArgs) throw new MessageError("mcp.reEnterOrRemoveThisParameter");
  return { transport: "stdio", description: values.description, environment: values.environment ?? "default",
    image: values.image, command: values.command ?? "", argsSensitive: !!values.argsSensitive,
    args: values.dropArgs ? [] : values.args ? values.args.split(/\r?\n/) : values.argsSensitive ? undefined : [], env: edits(values.env) };
}

/** A field edited as private must stay private if another admin made the server field public. */
function reconcileRows(kind: RowKind, base: Row[] = [], local: Row[] = [], latest: Row[] = []) {
  const keyOf = (row: Row) => kind === "headers" ? row.name.toLowerCase() : row.name;
  const original = new Map(base.map(row => [keyOf(row), row]));
  const merged = new Map(latest.map(row => [keyOf(row), row]));
  for (const row of local) {
    const id = keyOf(row), before = original.get(id), remote = merged.get(id);
    if (before && row.value === before.value && !!row.sensitive === !!before.sensitive && !row.remove) continue;
    if (row.remove && !remote) continue;
    const declassified = before?.sensitive && !row.sensitive && !!row.value;
    merged.set(id, { ...row, existing: !!remote, configured: remote?.configured,
      sensitive: row.sensitive || (!!remote?.sensitive && !declassified) });
  }
  return [...merged.values()];
}

/** Applies local edits after the server revision has been explicitly reviewed. */
export function reconcileFields(base: Partial<Fields>, local: Fields, latest: Partial<Fields>): Partial<Fields> {
  const result = { ...local, ...latest };
  const localKeys = local.transport === "http"
    ? ["url", "auth", "bearer", "dropBearer", "clearMissingQuery", "headers", "query"] as const
    : ["environment", "image", "command", "args", "argsSensitive", "dropArgs", "env"] as const;
  const editedTransport = local.transport !== base.transport ||
    localKeys.some(key => JSON.stringify(local[key]) !== JSON.stringify(base[key]));
  if (local.transport !== latest.transport && editedTransport) {
    // Credentials from the previous transport are no longer present on the server.
    const retained = { ...local, name: local.name === base.name ? latest.name : local.name,
      description: local.description === base.description ? latest.description : local.description };
    for (const kind of ["headers", "query", "env"] as const)
      retained[kind] = local[kind]?.filter(row => !row.remove).map(row => ({ ...row, existing: false, configured: false }));
    return retained;
  }
  for (const key of ["name", "description", "url", "auth", "environment", "image", "command", "args", "argsSensitive"] as const) {
    Object.assign(result, { [key]: local[key] === base[key] ? latest[key] : local[key] });
  }
  if (local.args && local.args !== base.args && local.argsSensitive) result.argsSensitive = true;
  if (local.bearer && local.auth === "bearer" && !local.dropBearer) result.auth = "bearer";
  for (const kind of ["headers", "query", "env"] as const)
    result[kind] = reconcileRows(kind, base[kind], local[kind], latest[kind]);
  return result;
}
