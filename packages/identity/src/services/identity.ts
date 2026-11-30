import type { createAuthFactory } from "../adapters/better-auth";
import type { createIdentityRepository, createIdentityTransaction } from "../repositories/identity";
import { IdentityError, type Actor, type Role, type MemberLifecycle } from "../types";
import { createInvitationService } from "./invitations";

type Repository = ReturnType<typeof createIdentityRepository>;

const emailKey = (email: string) => email.trim().toLowerCase();
const sluglessName = (name: string) => {
  const normalized = name.trim();
  if (!normalized) throw new IdentityError(400, "A name is required");
  return normalized;
};

/** Provides server-side identities and tenant administration. */
export function createIdentityService(auth: ReturnType<ReturnType<typeof createAuthFactory>>,
  authFor: ReturnType<typeof createAuthFactory>, repository: Repository, transaction: ReturnType<typeof createIdentityTransaction>, lifecycle?: MemberLifecycle) {
  const actor = async (headers: Headers): Promise<(Actor & { name: string }) | null> => {
    const current = await auth.api.getSession({ headers });
    if (!current) return null;
    if (!(await repository.account(current.user.id))?.active) return null;
    return { userId: current.user.id, email: current.user.email, name: current.user.name,
      platformAdmin: await repository.isPlatformAdmin(current.user.id) };
  };
  const membership = async (organizationId: string, userId: string) => {
    const result = await repository.membership(organizationId, userId);
    return result?.active && result.member.active ? result.member : null;
  };
  const requireOrg = async (actor: Actor, id: string, admin = false) => {
    const org = await repository.organization(id);
    if (!org || (!org.active && !actor.platformAdmin)) throw new IdentityError(404, "Organization not found");
    if (actor.platformAdmin) return org;
    const access = await membership(id, actor.userId);
    if (!access) throw new IdentityError(404, "Organization not found");
    if (admin && access.role !== "admin") throw new IdentityError(403, "Administrator required");
    return org;
  };
  async function lockOrg(tx: Repository, id: string, current: Actor) {
    const org = await tx.organization(id, true);
    if (!org || (!org.active && !current.platformAdmin)) throw new IdentityError(404, "Organization not found");
    if (!current.platformAdmin) {
      const caller = await tx.activeMembership(id, current.userId);
      if (!caller) throw new IdentityError(404, "Organization not found");
      if (caller.role !== "admin") throw new IdentityError(403, "Administrator required");
    }
    return org;
  }
  return {
    actor, membership, activeMember: repository.activeMember, workspaceMember: repository.workspaceMember, requireOrg,
    /** Holds the account row through session creation so suspension cannot leave a racing login alive. */
    async signIn(request: Request) {
      const input: unknown = await (request.headers.get("content-type")?.includes("application/x-www-form-urlencoded")
        ? request.clone().formData().then((data) => Object.fromEntries(data)) : request.clone().json()).catch(() => null);
      if (!input || typeof input !== "object" || !("email" in input) || typeof input.email !== "string") return auth.handler(request);
      const email = input.email;
      return transaction(async (tx, connection) => {
        await tx.accountByEmail(email, true);
        return authFor(connection).handler(request);
      });
    },
    /** Serializes password changes that may replace sessions against account suspension. */
    async changePassword(current: Actor, request: Request) {
      return transaction(async (tx, connection) => {
        if (!(await tx.account(current.userId, true))?.active) throw new IdentityError(401, "Sign in required");
        return authFor(connection).handler(request);
      });
    },
    /** Supplies trusted account identities to explicitly assembled feature packages. */
    directory: {
      async accounts(current: Actor) {
        if (!current.platformAdmin) throw new IdentityError(403, "Platform administrator required");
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
        if (!current.platformAdmin) throw new IdentityError(403, "Platform administrator required");
        return repository.allOrganizations();
      },
      member: (scope: { organizationId: string; memberId: string }) => repository.memberIdentity(scope.organizationId, scope.memberId),
    },
    /** Serializes assignment against removal and invitations, sharing the connection with the workspace insert. */
    withActiveAssignee<T>(current: Actor, id: string, memberId: string, run: (tx: import("drizzle-orm/postgres-js").PostgresJsDatabase) => Promise<T>) {
      return transaction(async (tx, connection) => {
        const org = await lockOrg(tx, id, current);
        if (!org.active || !await tx.activeMember(id, memberId)) throw new IdentityError(409, "Member or organization is suspended");
        return run(connection);
      });
    },
    ...createInvitationService(authFor, repository, transaction, requireOrg, lockOrg),
    /** Aggregates all organization memberships without exposing account credentials or sessions. */
    async listUsers(current: Actor) {
      if (!current.platformAdmin) throw new IdentityError(403, "Platform administrator required");
      const rows = await repository.platformUsers();
      type Organization = NonNullable<typeof rows[number]["organization"]>;
      const users = new Map<string, Omit<typeof rows[number], "organization"> & { organizations: Organization[] }>();
      for (const { organization, ...account } of rows) {
        let entry = users.get(account.id);
        if (!entry) {
          entry = { ...account, organizations: [] };
          users.set(account.id, entry);
        }
        if (organization?.id) entry.organizations.push(organization);
      }
      return [...users.values()].map((entry) => ({ ...entry, canSuspend: entry.id !== current.userId }));
    },
    /** Suspends an account independently of its organization and model-budget settings. */
    async updateUser(current: Actor, id: string, active: boolean) {
      if (!current.platformAdmin) throw new IdentityError(403, "Platform administrator required");
      return transaction(async (tx, connection) => {
        await tx.accountStatusLock();
        if (!(await tx.account(current.userId))?.active) throw new IdentityError(401, "Sign in required");
        if (!await tx.isPlatformAdmin(current.userId)) throw new IdentityError(403, "Platform administrator required");
        const existing = await tx.account(id, true);
        if (!existing) throw new IdentityError(404, "User not found");
        if (!active && id === current.userId) throw new IdentityError(409, "不能停用当前登录的系统管理员账号。");
        if (!active && existing.active && await tx.isPlatformAdmin(id) && (await tx.activePlatformAdministrators()).length <= 1) {
          throw new IdentityError(409, "平台必须保留一位启用的系统管理员。");
        }
        if (existing.active === active) {
          if (!active) await tx.revokeAccountSessions(id);
          return { id, active, updatedAt: existing.updatedAt };
        }
        if (!active) {
          // Membership generation and workspace assignment also hold the organization lock.
          for (const membership of await tx.accountMemberships(id)) {
            await tx.organization(membership.organizationId, true);
            await lifecycle?.(connection, membership.organizationId, membership.id, "stop");
          }
        }
        await tx.revokeAccountSessions(id);
        return tx.updateAccountStatus(id, active);
      });
    },
    /** Changes only the authenticated account's display name. */
    async updateProfile(current: Actor, input: { name: string }) {
      const name = input.name.trim();
      if (!name) throw new IdentityError(400, "请输入姓名。");
      return repository.updateAccountName(current.userId, name);
    },
    async bootstrapAdmin(input: { email: string; name: string; password: string }) {
      return transaction(async (tx, connection) => {
        await tx.bootstrapLock();
        const email = emailKey(input.email);
        await tx.emailLock(email);
        const existing = await tx.accountByEmail(email);
        if (existing) {
          if (await tx.isPlatformAdmin(existing.id)) return existing.id;
          throw new Error("Bootstrap email already belongs to a non-admin account");
        }
        const created = await authFor(connection).api.signUpEmail({ body: { ...input, email } });
        await tx.addPlatformAdmin(created.user.id);
        return created.user.id;
      });
    },
    listOrganizations(current: Actor) {
      return current.platformAdmin ? repository.allOrganizations() : repository.organizationsFor(current.userId);
    },
    async createOrg(current: Actor, name: string) {
      if (!current.platformAdmin) throw new IdentityError(403, "Platform administrator required");
      return repository.createOrganization(sluglessName(name));
    },
    async updateOrg(current: Actor, id: string, patch: { active?: boolean; name?: string }) {
      if (!current.platformAdmin) throw new IdentityError(403, "Platform administrator required");
      const org = await requireOrg(current, id);
      return repository.updateOrganization(id, {
        name: patch.name === undefined ? org.name : sluglessName(patch.name), active: patch.active ?? org.active,
      });
    },
    async listMembers(current: Actor, id: string) {
      await requireOrg(current, id, true);
      return repository.members(id);
    },
    async updateMember(current: Actor, id: string, memberId: string, patch: { role?: Role; active?: boolean }) {
      return transaction(async (tx, connection) => {
        await lockOrg(tx, id, current);
        const existing = await tx.member(id, memberId);
        if (!existing) throw new IdentityError(404, "Member not found");
        const next = { role: patch.role ?? existing.role, active: patch.active ?? existing.active };
        if (existing.role === "admin" && existing.active && (next.role !== "admin" || !next.active)) {
          if (!(await tx.hasOtherActiveAdministrator(id, memberId))) throw new IdentityError(409, "Organization must retain an active administrator");
        }
        if (existing.active && !next.active) await lifecycle?.(connection, id, memberId, "stop");
        return tx.updateMember(memberId, next);
      });
    },
    async removeMember(current: Actor, id: string, memberId: string, generation: string, action: "retain" | "delete") {
      return transaction(async (tx, connection) => {
        await lockOrg(tx, id, current);
        const existing = await tx.member(id, memberId);
        if (!existing) throw new IdentityError(404, "Member not found");
        if (existing.generation !== generation) throw new IdentityError(409, "该成员已重新加入，请刷新列表后重新确认。");
        if (existing.active && existing.role === "admin" && !await tx.hasOtherActiveAdministrator(id, memberId))
          throw new IdentityError(409, "Organization must retain an active administrator");
        await lifecycle?.(connection, id, memberId, action);
        return tx.updateMember(memberId, { active: false, removedAt: new Date() });
      });
    },
  };
}
