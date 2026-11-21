import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { and, eq, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import * as schema from "../db/schema";

const { account, session, user, verification, platformAdmin, member, organization, invitation } = schema;
export type Role = "member" | "admin";
export interface IdentityDependencies { db: PostgresJsDatabase; baseURL: string; secret: string }
export interface Actor { userId: string; email: string; platformAdmin: boolean }
export class IdentityError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

const publicInvitation = {
  id: invitation.id, email: invitation.email, role: invitation.role, expiresAt: invitation.expiresAt,
  usedAt: invitation.usedAt, revokedAt: invitation.revokedAt,
};
const tokenHash = (token: string) => new Bun.CryptoHasher("sha256").update(token).digest("hex");
const emailKey = (email: string) => email.trim().toLowerCase();
const sluglessName = (name: string) => {
  const normalized = name.trim();
  if (!normalized) throw new IdentityError(400, "A name is required");
  return normalized;
};

/** Provides server-side identities and tenant administration. */
export function createIdentityService({ db, baseURL, secret }: IdentityDependencies) {
  const authFor = (connection: PostgresJsDatabase) => betterAuth({
    baseURL, secret, emailAndPassword: { enabled: true }, rateLimit: { enabled: true },
    database: drizzleAdapter(connection, { provider: "pg", schema: { user, session, account, verification } }),
    advanced: { database: { generateId: () => crypto.randomUUID() } },
  });
  const auth = authFor(db);
  const isPlatformAdmin = async (userId: string) =>
    !!(await db.select({ id: platformAdmin.id }).from(platformAdmin).where(eq(platformAdmin.userId, userId)))[0];
  const actor = async (headers: Headers): Promise<Actor | null> => {
    const current = await auth.api.getSession({ headers });
    if (!current) return null;
    return { userId: current.user.id, email: current.user.email, platformAdmin: await isPlatformAdmin(current.user.id) };
  };
  const membership = async (organizationId: string, userId: string) => {
    const [result] = await db.select({ member, active: organization.active }).from(member)
      .innerJoin(organization, eq(member.organizationId, organization.id))
      .where(and(eq(member.organizationId, organizationId), eq(member.userId, userId)));
    return result?.active && result.member.active ? result.member : null;
  };
  const activeMember = async (organizationId: string, id: string) =>
    (await db.select({ id: member.id }).from(member)
      .innerJoin(organization, eq(member.organizationId, organization.id))
      .where(and(eq(member.organizationId, organizationId), eq(member.id, id), eq(member.active, true), eq(organization.active, true))))[0] ?? null;
  const requireOrg = async (actor: Actor, id: string, admin = false) => {
    const [org] = await db.select().from(organization).where(eq(organization.id, id));
    if (!org || (!org.active && !actor.platformAdmin)) throw new IdentityError(404, "Organization not found");
    if (actor.platformAdmin) return org;
    const access = await membership(id, actor.userId);
    if (!access) throw new IdentityError(404, "Organization not found");
    if (admin && access.role !== "admin") throw new IdentityError(403, "Administrator required");
    return org;
  };
  async function lockOrg(tx: PostgresJsDatabase, id: string, current: Actor) {
    const [org] = await tx.select().from(organization).where(eq(organization.id, id)).for("update");
    if (!org || (!org.active && !current.platformAdmin)) throw new IdentityError(404, "Organization not found");
    if (!current.platformAdmin) {
      const [caller] = await tx.select().from(member).where(and(
        eq(member.organizationId, id), eq(member.userId, current.userId), eq(member.active, true),
      ));
      if (!caller) throw new IdentityError(404, "Organization not found");
      if (caller.role !== "admin") throw new IdentityError(403, "Administrator required");
    }
    return org;
  }
  return {
    auth, actor, membership, activeMember, requireOrg,
    async bootstrapAdmin(input: { email: string; name: string; password: string }) {
      return db.transaction(async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(161605, 1)`);
        const email = emailKey(input.email);
        const [existing] = await tx.select().from(user).where(eq(user.email, email));
        if (existing) {
          const [admin] = await tx.select().from(platformAdmin).where(eq(platformAdmin.userId, existing.id));
          if (admin) return existing.id;
          throw new Error("Bootstrap email already belongs to a non-admin account");
        }
        const created = await authFor(tx).api.signUpEmail({ body: { ...input, email } });
        await tx.insert(platformAdmin).values({ userId: created.user.id });
        return created.user.id;
      });
    },
    listOrganizations(current: Actor) {
      if (current.platformAdmin) return db.select({ ...organizationFields, role: sql<Role>`'admin'` }).from(organization);
      return db.select({ ...organizationFields, role: member.role }).from(member)
        .innerJoin(organization, eq(member.organizationId, organization.id))
        .where(and(eq(member.userId, current.userId), eq(member.active, true), eq(organization.active, true)));
    },
    async createOrg(current: Actor, name: string) {
      if (!current.platformAdmin) throw new IdentityError(403, "Platform administrator required");
      return (await db.insert(organization).values({ name: sluglessName(name) }).returning())[0]!;
    },
    async updateOrg(current: Actor, id: string, patch: { active?: boolean; name?: string }) {
      if (!current.platformAdmin) throw new IdentityError(403, "Platform administrator required");
      const org = await requireOrg(current, id);
      return (await db.update(organization).set({
        name: patch.name === undefined ? org.name : sluglessName(patch.name), active: patch.active ?? org.active,
      }).where(eq(organization.id, id)).returning())[0]!;
    },
    async listMembers(current: Actor, id: string) {
      await requireOrg(current, id, true);
      return db.select({ id: member.id, userId: user.id, name: user.name, email: user.email, role: member.role,
        active: member.active }).from(member).innerJoin(user, eq(user.id, member.userId)).where(eq(member.organizationId, id));
    },
    async updateMember(current: Actor, id: string, memberId: string, patch: { role?: Role; active?: boolean }) {
      return db.transaction(async (tx) => {
        await lockOrg(tx, id, current);
        const [existing] = await tx.select().from(member).where(and(eq(member.organizationId, id), eq(member.id, memberId)));
        if (!existing) throw new IdentityError(404, "Member not found");
        const next = { role: patch.role ?? existing.role, active: patch.active ?? existing.active };
        if (existing.role === "admin" && existing.active && (next.role !== "admin" || !next.active)) {
          const administrators = await tx.select({ id: member.id }).from(member)
            .where(and(eq(member.organizationId, id), eq(member.role, "admin"), eq(member.active, true))).limit(2);
          if (administrators.length < 2) throw new IdentityError(409, "Organization must retain an active administrator");
        }
        return (await tx.update(member).set(next).where(eq(member.id, memberId)).returning())[0]!;
      });
    },
    async listInvitations(current: Actor, id: string) {
      await requireOrg(current, id, true);
      return db.select(publicInvitation).from(invitation).where(eq(invitation.organizationId, id));
    },
    async invite(current: Actor, id: string, email: string, role: Role) {
      const token = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
      const expiresAt = new Date(Date.now() + 72 * 60 * 60 * 1000);
      return db.transaction(async (tx) => {
        if (!(await lockOrg(tx, id, current)).active) throw new IdentityError(409, "Organization is suspended");
        const [result] = await tx.insert(invitation).values({
          organizationId: id, email: emailKey(email), role, expiresAt, tokenHash: tokenHash(token),
        }).returning(publicInvitation);
        return { ...result!, token };
      });
    },
    async revokeInvitation(current: Actor, id: string, invitationId: string) {
      return db.transaction(async (tx) => {
        await lockOrg(tx, id, current);
        const [result] = await tx.update(invitation).set({ revokedAt: new Date() })
          .where(and(eq(invitation.organizationId, id), eq(invitation.id, invitationId))).returning(publicInvitation);
        if (!result) throw new IdentityError(404, "Invitation not found");
        return result;
      });
    },
    async accept(current: Actor | null, input: { token: string; name?: string; password?: string }) {
      return db.transaction(async (tx) => {
        const hash = tokenHash(input.token);
        const [found] = await tx.select().from(invitation).where(eq(invitation.tokenHash, hash));
        if (!found) throw new IdentityError(404, "Invitation not found");
        const [org] = await tx.select().from(organization).where(eq(organization.id, found.organizationId)).for("update");
        const [inv] = await tx.select().from(invitation).where(eq(invitation.id, found.id)).for("update");
        if (!org?.active || !inv || inv.revokedAt || inv.usedAt || inv.expiresAt <= new Date()) {
          throw new IdentityError(409, "Invitation is no longer valid");
        }
        const [existing] = await tx.select().from(user).where(eq(user.email, inv.email));
        let userId: string;
        if (existing) {
          if (existing.id !== current?.userId) throw new IdentityError(403, "Sign in with the invited email first");
          userId = existing.id;
        } else {
          if (current) throw new IdentityError(403, "Sign out to create the invited account");
          if (!input.name || !input.password) throw new IdentityError(400, "Name and password are required");
          const created = await authFor(tx).api.signUpEmail({ body: {
            email: inv.email, name: sluglessName(input.name), password: input.password,
          } });
          userId = created.user.id;
        }
        const [joined] = await tx.insert(member).values({ organizationId: org.id, userId, role: inv.role })
          .onConflictDoNothing().returning();
        if (!joined) throw new IdentityError(409, "You are already a member");
        await tx.update(invitation).set({ usedAt: new Date() }).where(eq(invitation.id, inv.id));
        return joined;
      });
    },
  };
}

const organizationFields = { id: organization.id, name: organization.name, active: organization.active };
