import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { can, capabilities, mergePermissions, resolveRoles, revokeDirectoryUser, type Principal } from "@mothership/authorization";
import type { createAuthFactory } from "../adapters/better-auth";
import { workbenchLoginAnchor, type createIdentityRepository, type createIdentityTransaction } from "../repositories/identity";
import { IdentityError, type Actor, type Role, type MemberLifecycle, type OrganizationLifecycle } from "../types";
import { createInvitationService } from "./invitations";
import type { createSessionReader } from "../adapters/session-reader";

type Repository = ReturnType<typeof createIdentityRepository>;

const grantActions = ["model", "skill", "agent", "knowledge", "mcp", "plugin", "extensionResource"].map(kind => kind + ".grant");
const canGrant = (current: Actor) => grantActions.some(action => can(current, action));

function requireAction(current: Principal, action: string) {
  if (!can(current, action)) throw new IdentityError(403, "没有操作权限", "PERMISSION_DENIED");
}

/** Reads the live actor and locks its platform bindings against reassignment until commit. */
async function lockedActor(tx: Repository, current: Actor) {
  if (!(await tx.account(current.userId))?.active) throw new IdentityError(401, "请重新登录", "UNAUTHENTICATED");
  return { ...current, ...await tx.platform(current.userId, true) };
}

const emailKey = (email: string) => email.trim().toLowerCase();
const sluglessName = (name: string) => {
  const normalized = name.trim();
  if (!normalized) throw new IdentityError(400, "A name is required", "ORGANIZATION_NAME_REQUIRED");
  return normalized;
};

/** Provides server-side identities and tenant administration. */
export function createIdentityService(authFor: ReturnType<typeof createAuthFactory>, repository: Repository, transaction: ReturnType<typeof createIdentityTransaction>,
  sessions: ReturnType<typeof createSessionReader>, lifecycle?: MemberLifecycle, organizationLifecycle?: OrganizationLifecycle) {
  const authenticated = async (headers: Headers) => {
    const current = await sessions.read(headers);
    if (!current) return null;
    if (!(await repository.account(current.user.id))?.active) return null;
    const expected = headers.get("X-Mothership-Account");
    if (expected && expected !== current.user.id)
      throw new IdentityError(409, "账号已在其他标签页切换，请确认当前账号后重试。", "ACCOUNT_CHANGED");
    return {
      session: current.session,
      actor: {
        userId: current.user.id,
        email: current.user.email,
        name: current.user.name,
        ...await repository.platform(current.user.id),
      },
    };
  };
  const actor = async (headers: Headers): Promise<(Actor & { name: string }) | null> => (await authenticated(headers))?.actor ?? null;
  /** The gateway keeps this signed-in anchor in its server-side handoff session. */
  const actorSession = async (headers: Headers): Promise<{ actor: Actor & { name: string }; anchor: ReturnType<typeof workbenchLoginAnchor> } | null> => {
    const current = await authenticated(headers);
    return current ? { actor: current.actor, anchor: workbenchLoginAnchor(current.session) } : null;
  };
  const membership = async (organizationId: string, userId: string) => {
    const row = await repository.activeMembership(organizationId, userId);
    return row ? repository.effectiveMember(row) : null;
  };

  async function organizationAccess(tx: Repository, current: Actor, id: string, action?: string, lock = false) {
    const org = await tx.organization(id, lock);
    if (!org) throw new IdentityError(404, "Organization not found", "ORGANIZATION_NOT_FOUND");
    const platform = lock ? await lockedActor(tx, current) : current;
    const platformAccess = can(platform, action ?? "organization.read");
    const visible = platformAccess || can(platform, "organization.read");
    const member = org.active ? await tx.activeMembership(id, current.userId) : undefined;
    if (!member && !visible) throw new IdentityError(404, "Organization not found", "ORGANIZATION_NOT_FOUND");
    const principal = member ? await tx.effectiveMember(member) : platform;
    if (action) requireAction(principal, action);
    return { org, principal };
  }
  const requireOrg = async (current: Actor, id: string, action?: string) =>
    (await organizationAccess(repository, current, id, action)).org;
  const lockOrg = (tx: Repository, id: string, current: Actor, action: string) =>
    organizationAccess(tx, current, id, action, true);

  return {
    actor, actorSession, membership, activeMember: repository.activeMember, workspaceMember: repository.workspaceMember, requireOrg,
    async me(current: Actor) {
      return { ...current, ...capabilities(current, await repository.catalog()) };
    },
    /** Grant editors need basic subject identities, without platform roles or membership histories. */
    async grantSubjects(current: Actor) {
      if (!canGrant(current)) throw new IdentityError(403, "没有操作权限", "PERMISSION_DENIED");
      return { users: await repository.grantUsers(), organizations: await repository.allOrganizations() };
    },
    /** Serializes password changes that may replace sessions against account suspension. */
    async changePassword(current: Actor, request: Request) {
      return transaction(async (tx, connection) => {
        if (!(await tx.account(current.userId, true))?.active) throw new IdentityError(401, "请重新登录", "UNAUTHENTICATED");
        return authFor(connection).handler(request);
      });
    },
    /** Supplies trusted account identities to explicitly assembled feature packages. */
    directory: {
      async accounts(current: Actor) {
        if (!["budget.read", "budget.update", "usage.read", "user.read"].some(action => can(current, action)))
          throw new IdentityError(403, "没有操作权限", "PERMISSION_DENIED");
        const rows = await repository.platformUsers();
        const accounts = new Map<string, { id: string; name: string; email: string; organizations: { id: string; name: string; active: boolean }[] }>();
        for (const row of rows) {
          let entry = accounts.get(row.id);
          if (!entry) { entry = { id: row.id, name: row.name, email: row.email, organizations: [] }; accounts.set(row.id, entry); }
          if (row.organization?.id) entry.organizations.push({ id: row.organization.id, name: row.organization.name ?? "未知组织", active: row.organization.active ?? false });
        }
        return [...accounts.values()];
      },
      account: repository.directoryAccount,
      organizations(current: Actor) {
        if (!canGrant(current) && !["model.read", "organization.read", "budget.read", "usage.read"].some(action => can(current, action)))
          throw new IdentityError(403, "没有操作权限", "PERMISSION_DENIED");
        return repository.allOrganizations();
      },
      member: (scope: { organizationId: string; memberId: string }, tx?: PostgresJsDatabase) =>
        repository.activeMember(scope.organizationId, scope.memberId, tx),
    },
    /** Serializes assignment against removal and invitations, sharing the connection with the workspace insert. */
    withActiveAssignee<T>(current: Actor, id: string, memberId: string, run: (tx: PostgresJsDatabase) => Promise<T>) {
      return transaction(async (tx, connection) => {
        const { org } = await lockOrg(tx, id, current, "workspace.assign");
        if (!org.active || !await tx.activeMember(id, memberId)) throw new IdentityError(409, "Member or organization is suspended", "MEMBER_OR_ORGANIZATION_INACTIVE");
        return run(connection);
      });
    },
    ...createInvitationService(authFor, repository, transaction, requireOrg, lockOrg, lockedActor),
    /** Aggregates all organization memberships without exposing account credentials or sessions. */
    async listUsers(current: Actor) {
      requireAction(current, "user.read");
      const rows = await repository.platformUsers();
      const catalog = await repository.catalog();
      const users = await repository.userRoles(rows.map(row => row.id));
      const members = await repository.memberRoles(rows.flatMap(row => row.organization?.memberId ? [row.organization.memberId] : []));
      type Organization = NonNullable<typeof rows[number]["organization"]> & { role: string | null; roleName: string | null };
      const results = new Map<string, Omit<typeof rows[number], "organization"> & { organizations: Organization[] }>();
      for (const { organization, ...account } of rows) {
        if (!results.has(account.id)) results.set(account.id, { ...account, organizations: [] });
        if (organization?.memberId) {
          const { role, roleName } = resolveRoles(catalog, members.get(organization.memberId));
          results.get(account.id)!.organizations.push({ ...organization, role, roleName });
        }
      }
      return [...results.values()].map(entry => {
        const { role, roleName } = resolveRoles(catalog, users.get(entry.id));
        return { ...entry, role, roleName, platformAdmin: role === "platform_admin", canSuspend: entry.id !== current.userId && can(current, "user.update") };
      });
    },
    /** Serialize status and role changes so simultaneous demotions cannot remove the final administrator. */
    async updateUser(current: Actor, id: string, patch: { active?: boolean; role?: string | null }) {
      const afterCommit: Array<() => void> = [];
      const result = await transaction(async (tx, connection) => {
        await tx.accountStatusLock();
        const caller = await lockedActor(tx, current);
        if (patch.active !== undefined || patch.role === undefined) requireAction(caller, "user.update");
        if (patch.role !== undefined) requireAction(caller, "user.assign");
        const existing = await tx.account(id, true);
        if (!existing) throw new IdentityError(404, "User not found", "ACCOUNT_NOT_FOUND");
        const active = patch.active ?? existing.active;
        if (!active && id === current.userId) throw new IdentityError(409, "不能停用当前登录的系统管理员账号。", "ACCOUNT_SELF_SUSPENSION");
        const target = await tx.platform(id);
        if (existing.active && target.platformAdmin && (!active || (patch.role !== undefined && patch.role !== "platform_admin"))
          && !await tx.hasOtherActivePlatformAdmin(id)) throw new IdentityError(409, "平台必须保留一位启用的系统管理员。", "ACCOUNT_LAST_PLATFORM_ADMIN");
        if (patch.role !== undefined) {
          const options = capabilities(caller, await tx.catalog()).platformRoles;
          if (patch.role !== null && !options.some(option => option.key === patch.role)) throw new IdentityError(403, "Role not assignable", "ROLE_NOT_ASSIGNABLE");
          await tx.bindPlatform(id, patch.role);
        }
        if (existing.active === active) {
          if (!active) await tx.revokeAccountSessions(id);
          return { id, active, updatedAt: existing.updatedAt };
        }
        if (!active) {
          await revokeDirectoryUser(connection, id);
          // Membership generation and workspace assignment also hold the organization lock.
          for (const membership of await tx.accountMemberships(id)) {
            await tx.organization(membership.organizationId, true);
            const notify = await lifecycle?.(connection, membership.organizationId, membership.id, "stop");
            if (notify) afterCommit.push(notify);
          }
        }
        await tx.revokeAccountSessions(id);
        return tx.updateAccountStatus(id, active);
      });
      for (const notify of afterCommit) notify();
      return result;
    },
    /** Changes only the authenticated account's display name. */
    async updateProfile(current: Actor, input: { name: string }) {
      const name = input.name.trim();
      if (!name) throw new IdentityError(400, "请输入姓名。", "ACCOUNT_NAME_REQUIRED");
      return repository.updateAccountName(current.userId, name);
    },
    async bootstrapAdmin(input: { email: string; name: string; password: string }) {
      return transaction(async (tx, connection) => {
        await tx.bootstrapLock();
        const email = emailKey(input.email);
        await tx.emailLock(email);
        const existing = await tx.accountByEmail(email);
        if (existing) {
          if ((await tx.platform(existing.id)).platformAdmin) return existing.id;
          throw new IdentityError(409, "Bootstrap email already belongs to a non-admin account", "ACCOUNT_BOOTSTRAP_CONFLICT");
        }
        const created = await authFor(connection).api.signUpEmail({ body: { ...input, email } });
        await tx.bindPlatform(created.user.id, "platform_admin");
        return created.user.id;
      });
    },
    async listOrganizations(current: Actor) {
      const memberships = await repository.organizationsFor(current.userId);
      const organizations = can(current, "organization.read") ? await repository.allOrganizations() : memberships;
      const byOrg = new Map(memberships.map(entry => [entry.id, entry.memberId]));
      const bindings = await repository.memberRoles([...byOrg.values()]);
      const catalog = await repository.catalog();
      return organizations.map(org => {
        const memberId = byOrg.get(org.id) ?? null;
        const local = resolveRoles(catalog, memberId ? bindings.get(memberId) : []);
        const permissions = mergePermissions(current.permissions, local.permissions);
        return { ...org, memberId, role: local.role, roleName: local.roleName,
          ...capabilities({ organizationId: org.id, permissions }, catalog) };
      });
    },
    async createOrg(current: Actor, name: string) {
      return transaction(async tx => {
        requireAction(await lockedActor(tx, current), "organization.create");
        return tx.createOrganization(sluglessName(name));
      });
    },
    async updateOrg(current: Actor, id: string, patch: { active?: boolean; name?: string }) {
      requireAction(current, "organization.update");
      const { result, notify } = await transaction(async (tx, connection) => {
        const { org } = await lockOrg(tx, id, current, "organization.update");
        const active = patch.active ?? org.active;
        const notify = org.active && !active ? await organizationLifecycle?.(connection, id) : undefined;
        const result = await tx.updateOrganization(id, { name: patch.name === undefined ? org.name : sluglessName(patch.name), active });
        return { result, notify };
      });
      notify?.();
      return result;
    },
    async listMembers(current: Actor, id: string) {
      await requireOrg(current, id, "member.read");
      const rows = await repository.members(id);
      const bindings = await repository.memberRoles(rows.map(row => row.id));
      const catalog = await repository.catalog();
      return rows.map(row => {
        const { role, roleName } = resolveRoles(catalog, bindings.get(row.id));
        return { ...row, role, roleName };
      });
    },
    async updateMember(current: Actor, id: string, memberId: string, patch: { role?: Role; active?: boolean }) {
      const { result, notify } = await transaction(async (tx, connection) => {
        const { principal } = await lockOrg(tx, id, current, patch.role === undefined ? "member.update" : "member.assign");
        if (patch.active !== undefined) requireAction(principal, "member.update");
        const catalog = await tx.catalog();
        if (patch.role !== undefined && !capabilities(principal, catalog).assignableRoles.some(option => option.key === patch.role))
          throw new IdentityError(403, "Role not assignable", "ROLE_NOT_ASSIGNABLE");
        const existing = await tx.member(id, memberId);
        if (!existing) throw new IdentityError(404, "Member not found", "MEMBER_NOT_FOUND");
        const before = resolveRoles(catalog, (await tx.memberRoles([memberId])).get(memberId));
        const next = { role: patch.role ?? before.role, active: patch.active ?? existing.active };
        if (before.role === "admin" && existing.active && (next.role !== "admin" || !next.active)) {
          if (!(await tx.hasOtherActiveAdministrator(id, memberId))) throw new IdentityError(409, "Organization must retain an active administrator", "ORGANIZATION_LAST_ADMIN");
        }
        const notify = existing.active && !next.active ? await lifecycle?.(connection, id, memberId, "stop") : undefined;
        if (patch.role !== undefined) await tx.bindMember(memberId, patch.role);
        const updated = await tx.updateMember(memberId, { active: next.active });
        return { result: { ...updated, role: next.role, roleName: catalog.find(role => role.key === next.role)?.name ?? null }, notify };
      });
      notify?.();
      return result;
    },
    async removeMember(current: Actor, id: string, memberId: string, generation: string, action: "retain" | "delete") {
      const { result, notify } = await transaction(async (tx, connection) => {
        const { principal } = await lockOrg(tx, id, current, "member.remove");
        if (action === "delete") requireAction(principal, "workspace.delete");
        const existing = await tx.member(id, memberId);
        if (!existing) throw new IdentityError(404, "Member not found", "MEMBER_NOT_FOUND");
        if (existing.generation !== generation) throw new IdentityError(409, "该成员已重新加入，请刷新列表后重新确认。", "MEMBER_GENERATION_CHANGED");
        const roles = (await tx.memberRoles([memberId])).get(memberId);
        if (existing.active && roles?.includes("admin") && !await tx.hasOtherActiveAdministrator(id, memberId))
          throw new IdentityError(409, "Organization must retain an active administrator", "ORGANIZATION_LAST_ADMIN");
        const notify = await lifecycle?.(connection, id, memberId, action);
        await tx.bindMember(memberId, null);
        return { result: await tx.updateMember(memberId, { active: false, removedAt: new Date() }), notify };
      });
      notify?.();
      return result;
    },
  };
}
