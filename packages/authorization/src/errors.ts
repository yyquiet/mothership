/** Deployment and binding failures are consumed by operators. HTTP denials reuse the common code. */
export const authorizationErrorCodes = [
  "AUTHORIZATION_CONFIG_INVALID", "AUTHORIZATION_ROLE_INVALID", "AUTHORIZATION_SCOPE_INVALID",
  "AUTHORIZATION_ACTION_INVALID", "AUTHORIZATION_ACTION_DUPLICATE", "AUTHORIZATION_ROLE_IN_USE",
  "AUTHORIZATION_ROLE_REQUIRED", "AUTHORIZATION_ROLE_UNKNOWN",
] as const;

export class AuthorizationError extends Error {
  constructor(readonly code: typeof authorizationErrorCodes[number] | "PERMISSION_DENIED", message: string) {
    super(message);
  }
}
