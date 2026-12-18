import { FailureText } from "@mothership/ui";
import { useT } from "@mothership/ui/i18n";

/** Only the acceptance API carries an envelope trace. Native sign-in failures share the mutation. */
export function invitationAcceptanceAdvice(error: Error) {
  if ("status" in error && error.status === 403 && "code" in error && error.code === "PERMISSION_DENIED" &&
      "requestId" in error && typeof error.requestId === "string" && error.requestId) {
    return "identity.refreshInvitationAndCheckAccount";
  }
}

/** Only definitive, scoped responses may stop a pending invitation operation. */
export function invitationConflict(error: Error | null) {
  if (!error || !("status" in error) || error.status !== 409 || !("code" in error)) return;
  switch (error.code) {
    case "INVITATION_ALREADY_ACCEPTED": return "identity.revokeAccepted";
    case "INVITATION_REVOKED": return "identity.revokeRevoked";
    case "INVITATION_EXPIRED": return "identity.revokeExpired";
  }
}

export function invitationUnavailable(error: Error | null) {
  if (!error || !("status" in error) || !("code" in error)) return false;
  return !!invitationConflict(error) || (error.status === 404 && error.code === "INVITATION_LINK_INVALID") ||
    (error.status === 409 && (error.code === "INVITATION_ORGANIZATION_INACTIVE" ||
      error.code === "INVITATION_ROLE_UNAVAILABLE" || error.code === "INVITATION_ALREADY_MEMBER"));
}

/** The server’s original conflict text addresses the invitee. Keep admin advice and the actual request ID together. */
export function RevocationFailure({ error }: { error: Error }) {
  const t = useT();
  const key = invitationConflict(error);
  if (!key) return <FailureText failure={error}/>;
  return <>{t(key)}
    {"requestId" in error && typeof error.requestId === "string" && error.requestId &&
      <details className="ms-failure-details"><summary>{t("errors.showDetails")}</summary>
        {"code" in error && typeof error.code === "string" && <div>{t("errors.codeLabel")} <code>{error.code}</code></div>}
        <div>{t("errors.requestLabel")} <code>{error.requestId}</code></div>
      </details>}
  </>;
}
