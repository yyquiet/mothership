import { defaultText, translate, type MessageKey } from "@mothership/ui/i18n";

/** Browser-only request boundary for identity administration. */
export type IdentityApi = <T>(path: string, method?: string, data?: unknown) => Promise<T>;

/** Role names and permitted choices come from the active server configuration. */
export type RoleOption = { key: string; name: string };

const roleLabels = new Map<string, MessageKey>([
  ["platform_admin", "identity.systemAdministrator"],
  ["admin", "identity.organizationAdministrator"],
  ["member", "identity.regularMember"],
]);

/** Translate only shipped labels. Deployments can rename built-ins or reuse their names for custom roles. */
export function roleDisplayName(key: string | null, name?: string | null) {
  const message = key && roleLabels.get(key);
  return message && name === defaultText(message) ? translate(message) : name ?? key;
}

/** Ant Design options for single-role assignments. */
export const roleOptions = (roles: RoleOption[]) => roles.map(({ key, name }) => ({ value: key, label: roleDisplayName(key, name) }));

/** An organization available to the system administrator, including suspended organizations. */
export type ManagementOrganization = { id: string; name: string; active: boolean; inviteRoles?: RoleOption[] };

/** A safe account profile and all its actual organization memberships. */
export type PlatformUser = {
  id: string;
  name: string;
  email: string;
  role: string | null;
  roleName: string | null;
  active: boolean;
  canSuspend: boolean;
  createdAt: string;
  updatedAt: string;
  organizations: (ManagementOrganization & {
    memberId: string;
    role: string;
    roleName: string;
    memberActive: boolean;
  })[];
};

/** An invitation's public history; legacy invitations may lack issuer and purpose metadata. */
export type PlatformInvitation = {
  id: string;
  email: string;
  organizationId: string | null;
  role: string | null;
  roleName: string | null;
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
  role?: string;
};
