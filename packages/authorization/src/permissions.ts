import { AuthorizationError } from "./errors";
/** A binding belongs to a platform account or to one organization membership. */
export type RoleScope = "platform" | "organization";
/** Scope for a single operation, ordered by breadth in mergePermissions. */
export type DataScope = "all" | "organization" | "self";
/** Effective permissions contain no patterns or denial rules. */
export type Permissions = Record<string, DataScope>;
/** Only verified identities should be passed to the server-side checks. */
export interface Principal {
  permissions?: Permissions;
  organizationId?: string;
  userId?: string;
  memberId?: string | null;
  id?: string;
}
/** Context is supplied by the resource owner after resolving the target. */
export interface PermissionContext {
  organizationId?: string;
  memberId?: string;
  ownerMemberId?: string;
  ownerUserId?: string;
}
/** Validated deployment configuration, with all patterns expanded. */
export interface RoleDefinition { key: string; name: string; scope: RoleScope; permissions: Permissions }

const ranks = { self: 1, organization: 2, all: 3 };
const platform: DataScope[] = ["all"];
const organization: DataScope[] = ["all", "organization"];
const personal: DataScope[] = ["all", "organization", "self"];
const actions = new Map<string, { key: string; scopes: DataScope[]; requiresGrant: boolean }>();
function register(module: string, operations: string, scopes = platform, requiresGrant = false) {
  for (const verb of operations.split(" ")) {
    const key = module + "." + verb;
    actions.set(key, { key, scopes, requiresGrant });
  }
}
register("scheduler", "read manage run");
register("extension", "manage read configure bindPolicy restart uninstall");
// 组织扩展管理只控制显式开放给组织管理员的业务，不授予安装或配置权限。
register("organizationExtension", "manage", organization);
register("user", "read update assign");
register("organization", "read", organization);
register("organization", "create update");
register("member", "read update remove assign", organization);
register("invitation", "read create revoke", organization);
register("pool", "read manage");
register("node", "read manage recover");
register("budget", "read update reset rotate");
register("usage", "read");
register("workspace", "assign update options stop restart retry delete", organization);
register("workspace", "read start open", personal);
register("workbench", "manage", personal);
register("model", "read create update test enable grant delete");
register("model", "catalog", organization);
for (const module of ["skill", "agent", "mcp", "knowledge", "plugin", "extensionResource"]) {
  register(module, "read write grant enable publish");
}
register("mcp", "test");
register("knowledge", "native");
register("plugin", "review upload forceInstall");
register("plugin", "submit export", organization);
for (const module of ["model", "skill", "agent", "mcp", "knowledge", "plugin", "extensionResource"]) {
  register(module, "use", organization, true);
}

/** The deployment catalog is the only source of permitted wildcard expansions. */
export const permissionCatalog = [...actions.values()];

/** Resolve the data range and whether a separate ACL predicate is mandatory. */
export function accessScope(actor: Principal | null | undefined, action: string) {
  const entry = actions.get(action);
  const scope = actor?.permissions?.[action];
  return entry && scope && entry.scopes.includes(scope) ? { scope, requiresGrant: entry.requiresGrant } : null;
}

/** Checks RBAC and ownership. Resource use also needs the grant predicate from the ACL entry point. */
export function can(actor: Principal | null | undefined, action: string, context: PermissionContext = {}) {
  const scope = accessScope(actor, action)?.scope;
  if (!scope || !actor) return false;
  if (actor.organizationId && context.organizationId && actor.organizationId !== context.organizationId) return false;
  if (scope !== "all" && !actor.organizationId) return false;
  // A platform wildcard can administer a workspace but cannot enter another member's session.
  if (scope === "self" || action === "workspace.open" || action === "workbench.manage") {
    const memberId = actor.memberId ?? actor.id ?? context.memberId;
    if (context.ownerMemberId) return memberId === context.ownerMemberId;
    return !!context.ownerUserId && actor.userId === context.ownerUserId;
  }
  return true;
}

/** Throws a transport-independent error when RBAC denies the requested operation. */
export function requirePermission(actor: Principal, action: string, context?: PermissionContext) {
  if (!can(actor, action, context)) throw new AuthorizationError("PERMISSION_DENIED", "Permission denied: " + action);
}

/** Preserves input order, allowing checks for different objects in the same batch. */
export function canMany(actor: Principal, checks: readonly (string | { action: string; context?: PermissionContext })[]) {
  return checks.map(check => typeof check === "string" ? can(actor, check) : can(actor, check.action, check.context));
}

/** Union of all effective bindings, computed separately for every action. */
export function mergePermissions(...sources: (Permissions | undefined)[]): Permissions {
  const merged: Permissions = {};
  for (const permissions of sources) {
    for (const [action, scope] of Object.entries(permissions ?? {})) {
      if (!merged[action] || ranks[scope] > ranks[merged[action]]) merged[action] = scope;
    }
  }
  return merged;
}

/** A role may never grant an action or scope that its assigner lacks. */
export function coversRole(actor: Principal, target: RoleDefinition) {
  return Object.entries(target.permissions).every(([action, scope]) => {
    const own = accessScope(actor, action);
    return !!own && ranks[own.scope] >= ranks[scope];
  });
}

/** These options are also used for mutation checks so hidden roles cannot be selected by direct requests. */
export function capabilities(actor: Principal, roles: readonly RoleDefinition[]) {
  const covered = roles.filter(role => coversRole(actor, role));
  const option = ({ key, name }: RoleDefinition) => ({ key, name });
  const organization = covered.filter(role => role.scope === "organization");
  const assign = can(actor, "member.assign");
  return {
    permissions: actor.permissions ?? {},
    inviteRoles: can(actor, "invitation.create") ? organization.filter(role => assign || role.key === "member").map(option) : [],
    assignableRoles: assign ? organization.map(option) : [],
    platformRoles: can(actor, "user.assign") ? covered.filter(role => role.scope === "platform").map(option) : [],
  };
}

function fields(input: unknown, keys: string[]) {
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).some(key => !keys.includes(key))) {
    throw new AuthorizationError("AUTHORIZATION_CONFIG_INVALID", "Invalid authorization configuration, expected " + keys.join(", "));
  }
  return input as Record<string, unknown>;
}

/** Reject invalid patterns and ambiguous grants before writing any deployment state. */
export function parseRoles(input: unknown): RoleDefinition[] {
  const { roles } = fields(input, ["roles"]);
  if (!Array.isArray(roles) || !roles.length) throw new AuthorizationError("AUTHORIZATION_CONFIG_INVALID", "Expected a non-empty roles list");
  const seen = new Set<string>();
  return roles.map(raw => {
    const { key, name, scope, permissions: grants } = fields(raw, ["key", "name", "scope", "permissions"]);
    if (typeof key !== "string" || !/^[a-z][a-z0-9_-]{0,63}$/.test(key) || seen.has(key)
      || typeof name !== "string" || !name.trim() || !Array.isArray(grants)
      || (scope !== "platform" && scope !== "organization")) throw new AuthorizationError("AUTHORIZATION_ROLE_INVALID", "Invalid or duplicate role");
    seen.add(key);
    const permissions: Permissions = {};
    for (const rawGrant of grants) {
      const { key: action, scope: range } = fields(rawGrant, ["key", "scope"]);
      if (typeof action !== "string" || (range !== "self" && range !== "organization" && range !== "all")
        || (scope === "organization" && range === "all")) throw new AuthorizationError("AUTHORIZATION_SCOPE_INVALID", "Invalid grant scope in " + key);
      const matches = permissionCatalog.filter(entry =>
        (action === "*" || action === entry.key || action === entry.key.split(".")[0] + ".*") && entry.scopes.includes(range));
      if (!matches.length) throw new AuthorizationError("AUTHORIZATION_ACTION_INVALID", "Unknown or forbidden action in " + key);
      for (const match of matches) {
        if (Object.hasOwn(permissions, match.key)) throw new AuthorizationError("AUTHORIZATION_ACTION_DUPLICATE", "Duplicate action in " + key + ": " + match.key);
        permissions[match.key] = range;
      }
    }
    return { key, name: name.trim(), scope, permissions };
  });
}
