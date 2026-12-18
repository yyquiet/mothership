import { can, capabilities, type Principal, type RoleDefinition } from "@mothership/authorization";
import type { createAuthFactory } from "../adapters/better-auth";
import type { createIdentityRepository, createIdentityTransaction } from "../repositories/identity";
import { IdentityError, type Actor, type Role } from "../types";

type Repository = ReturnType<typeof createIdentityRepository>;
type Invitation = NonNullable<Awaited<ReturnType<Repository["invitation"]>>>;
type Organization = NonNullable<Awaited<ReturnType<Repository["organization"]>>>;
type OrganizationAccess = (current: Actor, id: string, action: string) => Promise<Organization>;
type OrganizationLock = (tx: Repository, id: string, current: Actor, action: string) => Promise<{ org: Organization; principal: Principal }>;

function requireGlobal(current: Actor, action: string) {
  if (!can(current, action)) throw new IdentityError(403, "没有操作权限", "PERMISSION_DENIED");
}

function withRoleName<T extends { role: string | null }>(entry: T, roles: RoleDefinition[]) {
  return { ...entry, roleName: roles.find(role => role.key === entry.role && role.scope === "organization")?.name ?? null };
}

const tokenHash = (token: string) => new Bun.CryptoHasher("sha256").update(token).digest("hex");
const emailKey = (email: string) => email.trim().toLowerCase();

/** A pending invitation can be revoked even when its organization has been suspended. */
function requirePending(inv: Invitation) {
  if (inv.usedAt) throw new IdentityError(409, "该邀请已被接受，请直接登录平台。", "INVITATION_ALREADY_ACCEPTED");
  if (inv.revokedAt) throw new IdentityError(409, "该邀请已撤销，请联系管理员重新邀请。", "INVITATION_REVOKED");
  if (inv.expiresAt <= new Date()) throw new IdentityError(409, "该邀请已过期，请联系管理员重新邀请。", "INVITATION_EXPIRED");
}

/** Preview and acceptance also require the optional organization to remain active. */
function requireAcceptable(inv: Invitation, org: Organization | undefined) {
  requirePending(inv);
  if (inv.organizationId && !org?.active) throw new IdentityError(409, "受邀组织已停用，请联系管理员。", "INVITATION_ORGANIZATION_INACTIVE");
}

/** Shares invitation rules between platform administration and the existing tenant endpoints. */
export function createInvitationService(authFor: ReturnType<typeof createAuthFactory>, repository: Repository,
  transaction: ReturnType<typeof createIdentityTransaction>, requireOrg: OrganizationAccess, lockOrg: OrganizationLock,
  lockedActor: (tx: Repository, current: Actor) => Promise<Actor>) {
  /** Creates an invitation while serializing account and duplicate checks for the normalized email. */
  const create = (current: Actor, organizationId: string | null, rawEmail: string, role: Role | null, global = false) =>
    transaction(async (tx) => {
      // Every flow acquires organization, email, then invitation locks to avoid cross-flow deadlocks.
      await tx.lockConfiguration();
      if (global) requireGlobal(await lockedActor(tx, current), "invitation.create");
      const catalog = await tx.catalog();
      if (organizationId) {
        const { org, principal } = await lockOrg(tx, organizationId, current, "invitation.create");
        if (!org.active) throw new IdentityError(409, "该组织已停用，无法创建邀请。", "INVITATION_ORGANIZATION_DISABLED");
        if (!catalog.some(entry => entry.key === role && entry.scope === "organization"))
          throw new IdentityError(400, "Invalid organization role", "INVITATION_ROLE_INVALID");
        if (!capabilities(principal, catalog).inviteRoles.some(entry => entry.key === role))
          throw new IdentityError(403, "Role not assignable", "ROLE_NOT_ASSIGNABLE");
      }
      const email = emailKey(rawEmail);
      await tx.emailLock(email);
      const account = await tx.accountByEmail(email);
      if (account && !account.active) throw new IdentityError(409, "该账号已停用，请先在用户管理中恢复。", "INVITATION_ACCOUNT_DISABLED");
      if (!organizationId && account) throw new IdentityError(409, "该邮箱已注册，无需再次邀请注册。", "INVITATION_EMAIL_REGISTERED");
      const existing = organizationId && account && await tx.membership(organizationId, account.id);
      if (existing && existing.member.active) throw new IdentityError(409, "该用户已在当前组织中，无需重复邀请。", "INVITATION_MEMBER_EXISTS");
      if (existing) throw new IdentityError(409, "该用户已是本组织成员且已停用，请在成员列表中恢复。", "INVITATION_MEMBER_DISABLED");
      if (await tx.pendingInvitation(email, organizationId)) {
        throw new IdentityError(409, "该邮箱已有待接受的有效邀请，请使用已有邀请或撤销后重新邀请。", "INVITATION_PENDING");
      }
      const token = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
      const created = await tx.createInvitation({ organizationId, email, role, inviterId: current.userId,
        requiresRegistration: !account, expiresAt: new Date(Date.now() + 72 * 60 * 60 * 1000), tokenHash: tokenHash(token) });
      return { ...withRoleName((await tx.globalInvitation(created.id))!, catalog), token };
    });

  /** Revokes only a pending invitation, with an optional tenant scope imposed by the caller. */
  const revoke = (current: Actor, invitationId: string, organizationId?: string) => transaction(async (tx) => {
    if (!organizationId) requireGlobal(await lockedActor(tx, current), "invitation.revoke");
    const found = await tx.invitation(invitationId);
    if (!found || (organizationId !== undefined && found.organizationId !== organizationId)) {
      throw new IdentityError(404, "邀请不存在。", "INVITATION_NOT_FOUND");
    }
    if (found.organizationId) await lockOrg(tx, found.organizationId, current, "invitation.revoke");
    await tx.emailLock(emailKey(found.email));
    const inv = (await tx.lockInvitation(found.id))!;
    requirePending(inv);
    return withRoleName((await tx.revokeInvitation(inv.id))!, await tx.catalog());
  });

  return {
    /** Lists global invitation history without token hashes or authentication data. */
    async listGlobalInvitations(current: Actor) {
      requireGlobal(current, "invitation.read");
      const catalog = await repository.catalog();
      return (await repository.globalInvitations()).map(entry => withRoleName(entry, catalog));
    },
    /** Invites a new account alone, or a new or existing account into one organization. */
    inviteGlobally(current: Actor, input: { email: string; organizationId?: string; role?: Role }) {
      requireGlobal(current, "invitation.create");
      if (!input.organizationId && input.role !== undefined) throw new IdentityError(400, "未指定组织时不能设置组织角色。", "INVITATION_ORGANIZATION_REQUIRED");
      return create(current, input.organizationId ?? null, input.email, input.organizationId ? input.role ?? "member" : null, true);
    },
    /** Retains the tenant-scoped invitation list for organization administrators. */
    async listInvitations(current: Actor, id: string) {
      await requireOrg(current, id, "invitation.read");
      const catalog = await repository.catalog();
      return (await repository.invitations(id)).map(entry => withRoleName(entry, catalog));
    },
    /** Uses the same duplicate and account rules as platform invitations. */
    invite(current: Actor, id: string, email: string, role: Role) {
      return create(current, id, email, role);
    },
    /** Revokes a pending invitation within the organization administrator's scope. */
    async revokeInvitation(current: Actor, id: string, invitationId: string) {
      await requireOrg(current, id, "invitation.revoke");
      return revoke(current, invitationId, id);
    },
    /** Lets platform administrators revoke a pending invitation in any scope. */
    revokeGlobalInvitation(current: Actor, invitationId: string) {
      requireGlobal(current, "invitation.revoke");
      return revoke(current, invitationId);
    },
    /** Reveals only the existing account and membership state to holders of a valid token. */
    async previewInvitation(token: string) {
      const inv = await repository.invitationByHash(tokenHash(token));
      if (!inv) throw new IdentityError(404, "邀请链接无效，请联系管理员。", "INVITATION_LINK_INVALID");
      const org = inv.organizationId ? await repository.organization(inv.organizationId) : undefined;
      requireAcceptable(inv, org);
      const account = await repository.accountByEmail(inv.email);
      const existing = org && account && await repository.membership(org.id, account.id);
      return withRoleName({ email: inv.email, organization: org ? { id: org.id, name: org.name } : null, role: inv.role,
        hasAccount: !!account, memberStatus: existing ? existing.member.active ? "active" : "inactive" : null }, await repository.catalog());
    },
    /** Atomically creates an account if needed, joins its optional organization, and consumes the token. */
    accept(current: Actor | null, input: { token: string; name?: string; password?: string }) {
      return transaction(async (tx, connection) => {
        await tx.accountStatusLock();
        await tx.lockConfiguration();
        const found = await tx.invitationByHash(tokenHash(input.token));
        if (!found) throw new IdentityError(404, "邀请链接无效，请联系管理员。", "INVITATION_LINK_INVALID");
        const org = found.organizationId ? await tx.organization(found.organizationId, true) : undefined;
        await tx.emailLock(emailKey(found.email));
        const inv = (await tx.lockInvitation(found.id))!;
        requireAcceptable(inv, org);
        const catalog = await tx.catalog();
        if (org && !catalog.some(entry => entry.key === inv.role && entry.scope === "organization"))
          throw new IdentityError(409, "受邀角色已失效，请联系管理员。", "INVITATION_ROLE_UNAVAILABLE");
        const existing = await tx.accountByEmail(inv.email);
        let userId: string;
        if (existing) {
          if (!existing.active) throw new IdentityError(403, "请使用受邀邮箱登录后接受邀请。", "INVITATION_SIGN_IN_REQUIRED");
          if (existing.id !== current?.userId || emailKey(current.email) !== emailKey(inv.email)) {
            throw new IdentityError(403, "请使用受邀邮箱登录后接受邀请。", "INVITATION_SIGN_IN_REQUIRED");
          }
          userId = existing.id;
        } else {
          if (current) throw new IdentityError(403, "请先退出当前账号，再创建受邀账号。", "INVITATION_SIGN_OUT_REQUIRED");
          if (!input.name?.trim() || !input.password) throw new IdentityError(400, "请填写姓名并设置密码。", "INVITATION_PROFILE_REQUIRED");
          const created = await authFor(connection).api.signUpEmail({ body: {
            email: emailKey(inv.email), name: input.name.trim(), password: input.password,
          } });
          userId = created.user.id;
        }
        const joined = org && inv.role ? await tx.join(org.id, userId, inv.role) : undefined;
        if (org && !joined) throw new IdentityError(409, "您已是本组织成员，无需再次加入；如已停用，请联系组织管理员恢复。", "INVITATION_ALREADY_MEMBER");
        await tx.consumeInvitation(inv.id);
        return joined ? withRoleName(joined, catalog) : { id: userId };
      });
    },
  };
}
