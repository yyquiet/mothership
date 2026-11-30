/** Browser-only request boundary for identity administration. */
export type IdentityApi = <T>(path: string, method?: string, data?: unknown) => Promise<T>;

/** An organization available to the system administrator, including suspended organizations. */
export type ManagementOrganization = { id: string; name: string; active: boolean };

/** A safe account profile and all its actual organization memberships. */
export type PlatformUser = {
  id: string;
  name: string;
  email: string;
  platformAdmin: boolean;
  active: boolean;
  canSuspend: boolean;
  createdAt: string;
  updatedAt: string;
  organizations: (ManagementOrganization & {
    memberId: string;
    role: "admin" | "member";
    memberActive: boolean;
  })[];
};

/** An invitation's public history; legacy invitations may lack issuer and purpose metadata. */
export type PlatformInvitation = {
  id: string;
  email: string;
  organizationId: string | null;
  role: "admin" | "member" | null;
  requiresRegistration: boolean | null;
  inviterId: string | null;
  createdAt: string;
  expiresAt: string;
  usedAt: string | null;
  revokedAt: string | null;
  organization: ManagementOrganization | null;
  inviter: { id: string; name: string } | null;
};

/** Prefills an invitation without granting or changing a membership before acceptance. */
export type InvitationPreset = {
  email?: string;
  organizationId?: string;
  role?: "admin" | "member";
};
