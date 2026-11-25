import type { createAuthFactory } from "../adapters/better-auth";
import type { createIdentityRepository, createIdentityTransaction } from "../repositories/identity";
import { IdentityError, type Actor, type Role } from "../types";

type Repository = ReturnType<typeof createIdentityRepository>;

const tokenHash = (token: string) => new Bun.CryptoHasher("sha256").update(token).digest("hex");
const emailKey = (email: string) => email.trim().toLowerCase();
const sluglessName = (name: string) => {
  const normalized = name.trim();
  if (!normalized) throw new IdentityError(400, "A name is required");
  return normalized;
};

/** Provides server-side identities and tenant administration. */
export function createIdentityService(auth: ReturnType<ReturnType<typeof createAuthFactory>>,
  authFor: ReturnType<typeof createAuthFactory>, repository: Repository, transaction: ReturnType<typeof createIdentityTransaction>) {
  const actor = async (headers: Headers): Promise<(Actor & { name: string }) | null> => {
    const current = await auth.api.getSession({ headers });
    if (!current) return null;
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
    actor, membership, activeMember: repository.activeMember, requireOrg,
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
      return transaction(async (tx) => {
        await lockOrg(tx, id, current);
        const existing = await tx.member(id, memberId);
        if (!existing) throw new IdentityError(404, "Member not found");
        const next = { role: patch.role ?? existing.role, active: patch.active ?? existing.active };
        if (existing.role === "admin" && existing.active && (next.role !== "admin" || !next.active)) {
          if (!(await tx.hasMultipleAdministrators(id))) throw new IdentityError(409, "Organization must retain an active administrator");
        }
        return tx.updateMember(memberId, next);
      });
    },
    async listInvitations(current: Actor, id: string) {
      await requireOrg(current, id, true);
      return repository.invitations(id);
    },
    async invite(current: Actor, id: string, email: string, role: Role) {
      const token = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
      const expiresAt = new Date(Date.now() + 72 * 60 * 60 * 1000);
      return transaction(async (tx) => {
        if (!(await lockOrg(tx, id, current)).active) throw new IdentityError(409, "Organization is suspended");
        const account = await tx.accountByEmail(emailKey(email));
        const existing = account && await tx.membership(id, account.id);
        if (existing) throw new IdentityError(409, existing.member.active
          ? "该用户已在当前组织中，无需重复邀请。" : "该用户已是本组织成员且已停用，请在成员列表中恢复。");
        const result = await tx.createInvitation({
          organizationId: id, email: emailKey(email), role, expiresAt, tokenHash: tokenHash(token),
        });
        return { ...result, token };
      });
    },
    async revokeInvitation(current: Actor, id: string, invitationId: string) {
      return transaction(async (tx) => {
        await lockOrg(tx, id, current);
        const result = await tx.revokeInvitation(id, invitationId);
        if (!result) throw new IdentityError(404, "Invitation not found");
        return result;
      });
    },
    /** Reveals the join flow only to holders of a currently valid invitation. */
    async previewInvitation(token: string) {
      const inv = await repository.invitationByHash(tokenHash(token));
      if (!inv) throw new IdentityError(404, "邀请链接无效，请联系组织管理员。");
      const org = await repository.organization(inv.organizationId);
      if (inv.usedAt) throw new IdentityError(409, "该邀请已被接受，请直接登录平台。");
      if (!org?.active || inv.revokedAt || inv.expiresAt <= new Date()) {
        throw new IdentityError(409, "邀请已失效，请联系组织管理员重新邀请。");
      }
      const account = await repository.accountByEmail(inv.email);
      const existing = account && await repository.membership(org.id, account.id);
      return {
        email: inv.email, organization: { id: org.id, name: org.name }, role: inv.role, hasAccount: !!account,
        memberStatus: existing ? existing.member.active ? "active" : "inactive" : null,
      };
    },
    async accept(current: Actor | null, input: { token: string; name?: string; password?: string }) {
      return transaction(async (tx, connection) => {
        const hash = tokenHash(input.token);
        const found = await tx.invitationByHash(hash);
        if (!found) throw new IdentityError(404, "邀请链接无效，请联系组织管理员。");
        // Acquire the organization lock before the invitation lock, as in revocation.
        const org = await tx.organization(found.organizationId, true);
        const inv = await tx.lockInvitation(found.id);
        if (!org?.active || !inv || inv.revokedAt || inv.usedAt || inv.expiresAt <= new Date()) {
          throw new IdentityError(409, "邀请已失效或已被接受，请联系组织管理员。");
        }
        const existing = await tx.accountByEmail(inv.email);
        let userId: string;
        if (existing) {
          if (existing.id !== current?.userId) throw new IdentityError(403, "请使用受邀邮箱登录后加入组织。");
          userId = existing.id;
        } else {
          if (current) throw new IdentityError(403, "请先退出当前账号，再创建受邀账号。");
          if (!input.name || !input.password) throw new IdentityError(400, "请填写姓名并设置密码。");
          const created = await authFor(connection).api.signUpEmail({ body: {
            email: inv.email, name: sluglessName(input.name), password: input.password,
          } });
          userId = created.user.id;
        }
        const joined = await tx.join(org.id, userId, inv.role);
        if (!joined) throw new IdentityError(409, "您已是本组织成员，无需再次加入；如已停用，请联系组织管理员恢复。");
        await tx.consumeInvitation(inv.id);
        return joined;
      });
    },
  };
}
