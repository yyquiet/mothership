import { invitationAcceptanceAdvice, invitationUnavailable } from "./invitation-failure";
import { roleDisplayName } from "./user-management-types";
import { MessageError, translatedText, useT } from "@mothership/ui/i18n";
import { Alert, Button, Card, Form, Input, Spin, Typography } from "antd";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Brand, FailureText, LanguageSwitcher, useBrand, type BrowserApi } from "@mothership/ui";

type Api = BrowserApi;
type Actor = { userId: string; email: string };
type InvitationPreview = {
  email: string;
  organization: { id: string; name: string } | null;
  role: string | null;
  roleName: string | null;
  hasAccount: boolean;
  memberStatus: "active" | "inactive" | null;
};
type JoinInput = { name?: string; password?: string };

/** Validates one invitation and keeps its form and mutation state isolated from other links. */
function InvitationContent({ api, token }: { api: Api; token: string }) {
  const t = useT();
  const brand = useBrand();
  const client = useQueryClient();
  const [accepted, setAccepted] = useState<"created" | "joined">();
  const actor = useQuery({ queryKey: ["me"], queryFn: async () => {
    try { return await api<Actor>("/api/me"); }
    catch (error) {
      if (error instanceof Error && "status" in error && error.status === 401) return null;
      throw error;
    }
  }, retry: false });
  const preview = useQuery({
    queryKey: ["invitation-preview", token], enabled: !!token && !accepted, retry: false,
    // Keep terminal failures and legacy denials stable until an explicit refresh.
    refetchOnWindowFocus: (query): boolean => !invitationUnavailable(query.state.error) && !invitationUnavailable(join.error) &&
      !(join.error && invitationAcceptanceAdvice(join.error)),
    queryFn: () => api<InvitationPreview>("/api/invitations/preview", "POST", { token }),
  });
  const info = preview.data;
  const organization = info?.organization;
  const matchingAccount = !!actor.data && actor.data.email.toLowerCase() === info?.email;
  const accounts = useQuery({ queryKey: ["account-sessions"], enabled: !!info && !matchingAccount,
    queryFn: () => api<{ id: string; email: string }[]>("/api/account-sessions") });
  const invitedAccount = accounts.data?.find(account => account.email.toLowerCase() === info?.email);
  async function sessionAction(path: string, body: unknown = {}) {
    return api(path, "POST", body, undefined, actor.data ? { "X-Mothership-Account": actor.data.userId } : undefined);
  }
  const join = useMutation({
    mutationFn: async (input: JoinInput) => {
      if (!info) throw new MessageError("identity.invitationStillLoadingTryAgainLater");
      if (info.hasAccount && !matchingAccount) {
        await sessionAction("/api/auth/sign-in/email", { email: info.email, password: input.password });
      }
      await api("/api/invitations/accept", "POST", { token, ...(!info.hasAccount ? input : {}) });
      return info.hasAccount ? "joined" as const : "created" as const;
    },
    onSuccess: (result) => {
      history.replaceState(null, "", "/invite");
      setAccepted(result);
      void client.invalidateQueries({ queryKey: ["organizations"] });
      void client.invalidateQueries({ queryKey: ["users"] });
      void client.invalidateQueries({ queryKey: ["platform-invitations"] });
    },
    onSettled: () => client.invalidateQueries({ queryKey: ["me"] }),
  });
  const chooseAccount = useMutation({ mutationFn: () => sessionAction(invitedAccount
    ? `/api/account-sessions/${invitedAccount.id}/activate` : "/api/account-sessions/deactivate"),
    onSettled: async () => { await Promise.all([client.invalidateQueries({ queryKey: ["me"] }), client.invalidateQueries({ queryKey: ["account-sessions"] })]); },
  });
  const unavailable = invitationUnavailable(join.error) ? join.error : preview.error;
  const advice = join.error && invitationAcceptanceAdvice(join.error);
  const issue = join.error && ("status" in join.error && join.error.status === 401 && !("code" in join.error && join.error.code === "UNAUTHENTICATED")
    ? t("identity.incorrectPasswordTryAgain") : <FailureText failure={join.error} summary={advice ? t(advice) : undefined}/>);

  let content;
  if (accepted) content = <Alert type="success" title={accepted === "created"
    ? organization ? t("identity.accountCreatedAndOrganizationJoined") : t("identity.accountCreated") : organization ? t("identity.organizationJoined") : t("identity.accountRegistered")}
    description={accepted === "created" ? t(organization ? "identity.signInAfterRegistration" : "identity.signInWithoutOrganization") : undefined}
    action={<Button href="/">{accepted === "created" ? t("identity.goToSignIn") : t("identity.enterPlatform")}</Button>}/>;
  else if (!token || unavailable) content = <Alert type="warning" role="alert" title={t("identity.invitationUnavailable")}
    description={<>{unavailable ? <FailureText failure={unavailable}/> : t("identity.invalidInvitationLinkContactYourOrganization")}
      <Button block style={{ marginTop: 16 }} href="/">{actor.data ? t("identity.goToPlatform") : t("identity.goToSignIn")}</Button>
    </>}/>;
  else if (preview.isPending || actor.isPending) content = <Spin aria-label={t("identity.loadingInvitation")}/>;
  else if (actor.error) content = <Alert type="error" title={t("identity.couldNotVerifySignInStatus")} description={<FailureText failure={actor.error}/>}
    action={<Button onClick={() => void actor.refetch()}>{t("common.retry")}</Button>}/>;
  else if (info) content = <>
    <Typography.Title level={4} style={{ overflowWrap: "anywhere" }}>{organization ? t("identity.join", { name: organization.name }) : t("identity.createAAccount", { name: brand.name })}</Typography.Title>
    <Typography.Paragraph type="secondary">{t("identity.invitedEmail")}{info.email}
      {organization && <><br/>{t("identity.organizationRole")}{roleDisplayName(info.role, info.roleName)}</>}
    </Typography.Paragraph>
    {!matchingAccount && (actor.data || invitedAccount) ? <>
      <Alert type="info" title={actor.data ? t("identity.signedInAccountDiffersFromThe") : t("identity.invitedAccountAlreadySignedIn")}
        description={t("identity.yourExistingAccountStaysSignedIn", { value: actor.data ? t("identity.currentAccount", { email: actor.data.email }) : "" })}/>
      {chooseAccount.error && <Alert type="error" role="alert" title={<FailureText failure={chooseAccount.error}/>}/>}
      {accounts.error && <Alert type="error" title={<FailureText failure={accounts.error}/>} action={<Button onClick={() => void accounts.refetch()}>{t("common.retry")}</Button>}/>}
      <Button block onClick={() => chooseAccount.mutate()} loading={chooseAccount.isPending} disabled={accounts.isPending || accounts.isError}>
        {invitedAccount ? t("identity.switchToInvitedAccount") : t("identity.continueWithInvitedEmail")}
      </Button>
    </> : info.memberStatus ? <Alert type={info.memberStatus === "active" ? "info" : "warning"}
      title={info.memberStatus === "active" ? t("identity.alreadyAMemberOfThisOrganization") : t("identity.accountDisabledInThisOrganization")}
      description={info.memberStatus === "inactive" ? t("identity.contactYourOrganizationAdministratorToRestore") : undefined}
      action={<Button href="/">{t("identity.goToPlatform")}</Button>}/> : !organization && info.hasAccount ? <Alert type="info"
      title={t("identity.thisEmailIsAlreadyRegistered")} description={t("identity.signInWithYourExistingAccount")}
      action={<Button href="/">{matchingAccount ? t("identity.enterPlatform") : t("identity.goToSignIn")}</Button>}/> :
    <Form<JoinInput> key={`${info.hasAccount}-${actor.data?.userId ?? "guest"}`} name="accept-invitation"
      layout="vertical" disabled={join.isPending} onFinish={(values) => join.mutate(values)}>
      <Typography.Title level={5}>{!info.hasAccount ? organization ? t("identity.createAccountAndJoin") : t("identity.createAccount")
        : matchingAccount ? t("identity.confirmMembership") : t("identity.signInToJoin")}</Typography.Title>
      <Typography.Paragraph type="secondary">{!info.hasAccount ? organization ? t("identity.enterYourNameAndSetA")
        : t("identity.enterYourNameAndSetA2")
        : matchingAccount ? t("identity.signedInWithTheInvitedAccount") : t("identity.thisEmailIsRegisteredSignIn")}</Typography.Paragraph>
      {!info.hasAccount && <Form.Item name="name" label={t("identity.name")} rules={[{ required: true, whitespace: true, message: translatedText("identity.enterAName") }]}>
        <Input maxLength={120} autoComplete="name"/>
      </Form.Item>}
      {!matchingAccount && <Form.Item name="password" label={info.hasAccount ? t("identity.password") : t("identity.setPassword")} rules={[
        { required: true, message: translatedText(info.hasAccount ? "identity.enterYourPassword2" : "identity.setAPassword") },
        ...(!info.hasAccount ? [{ min: 8, max: 128, message: translatedText("identity.use8To128Characters") }] : []),
      ]}>
        <Input.Password autoComplete={info.hasAccount ? "current-password" : "new-password"}/>
      </Form.Item>}
      {issue && <Alert type="error" role="alert" title={organization ? t("identity.couldNotJoin") : t("identity.registrationFailed")} description={issue}/>}
      <Button type="primary" htmlType="submit" loading={join.isPending} block>
        {!info.hasAccount ? organization ? t("identity.createAccountAndJoin") : t("identity.createAccount") : matchingAccount ? t("identity.joinOrganization") : t("identity.signInAndJoin")}
      </Button>
    </Form>}
  </>;
  return <main className="auth-page"><header className="auth-brand"><Brand/></header>
    <div style={{ marginTop: 16 }}><LanguageSwitcher/></div>
    <Card className="auth" title={info && !unavailable ? organization ? t("identity.acceptOrganizationInvitation") : t("identity.acceptRegistrationInvitation") : t("identity.acceptInvitation")}>{content}</Card>
  </main>;
}

/** Shows account creation or sign-in for the invitation in the current URL. */
export function InvitationPage({ api }: { api: Api }) {
  const [token, setToken] = useState(() => location.hash.slice(1));
  useEffect(() => {
    const update = () => setToken(location.hash.slice(1));
    window.addEventListener("hashchange", update);
    return () => window.removeEventListener("hashchange", update);
  }, []);
  return <InvitationContent key={token} api={api} token={token}/>;
}
