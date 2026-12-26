import { translatedText, useT } from "@mothership/ui/i18n";
import { Alert, Button, Form, Input } from "antd";
import { Brand, BrandMark, FailureText, LanguageSwitcher, useBrand } from "@mothership/ui";
import { useMutation } from "@tanstack/react-query";
import type { ReactNode } from "react";
import "./login.css";

type Credentials = { email: string; password: string };

/** Decorative map of the enterprise resources connected to a member's workspace. */
function ResourceOrbits() {
  const t = useT();
  return <div className="login-orbits" aria-hidden="true">
    <svg className="login-orbit-lines" viewBox="0 0 560 310" fill="none">
      <ellipse cx="280" cy="155" rx="228" ry="102" transform="rotate(-20 280 155)"/>
      <ellipse cx="280" cy="155" rx="228" ry="102" transform="rotate(20 280 155)"/>
      <ellipse cx="280" cy="155" rx="150" ry="139"/>
      <path d="M0 155h560M280 0v310" strokeDasharray="2 8" opacity=".4"/>
      <circle cx="87" cy="102" r="4" fill="var(--ms-accent)" stroke="none"/>
      <circle cx="468" cy="218" r="4" fill="var(--ms-accent)" stroke="none"/>
      <circle cx="280" cy="16" r="3" fill="var(--ms-orbit-dot)" stroke="none"/>
      <circle cx="280" cy="294" r="3" fill="var(--ms-orbit-dot)" stroke="none"/>
    </svg>
    <div className="login-orbit-core"><BrandMark/></div>
    <span className="login-orbit-label login-orbit-model"><span>01</span> <span className="login-orbit-text" title={t("common.models")}>{t("common.models")}</span></span>
    <span className="login-orbit-label login-orbit-skill"><span>02</span> <span className="login-orbit-text" title={t("common.skills")}>{t("common.skills")}</span></span>
    <span className="login-orbit-label login-orbit-mcp"><span>03</span> <span className="login-orbit-text" title={t("common.mcp")}>{t("common.mcp")}</span></span>
    <span className="login-orbit-label login-orbit-agent"><span>04</span> <span className="login-orbit-text" title={t("common.agent")}>{t("common.agent")}</span></span>
    <span className="login-orbit-caption">{t("identity.possibilitiesCaption")}</span>
  </div>;
}

/** Signs in an invited member and lets the application refresh its authenticated view. */
export function LoginPage({ api, onSignedIn, accountOptions, busy = false }: {
  api: <T>(path: string, method?: string, data?: unknown) => Promise<T>;
  onSignedIn: () => Promise<unknown>;
  accountOptions?: ReactNode; busy?: boolean;
}) {
  const t = useT();
  const brand = useBrand();
  const signIn = useMutation({
    mutationFn: (input: Credentials) => api("/api/auth/sign-in/email", "POST", input),
    onSuccess: onSignedIn,
  });
  const failure = signIn.error;
  const errorDescription = failure && "status" in failure && failure.status === 401
    ? t("identity.incorrectEmailOrPasswordCheckAnd")
    : failure && "status" in failure && failure.status === 429
      ? t("identity.tooManySignInAttemptsTry") : undefined;
  return <main className="login-page">
      <section className="login-story" aria-label={t("identity.enterpriseAgentPlatform", { name: brand.name })}>
        {brand.loginBackground && <img className="login-background" src={brand.loginBackground} alt=""/>}
        <header className="login-brand"><Brand/></header>
        <div className="login-story-content">
          <p className="login-eyebrow"><span/>{t("identity.anAgentPlatformForTeams")}</p>
          <h1>{brand.loginHeading ?? <>{t("identity.connectYourTools")}<br/>{t("identity.exploreNew")}<span className="login-title-accent">{t("identity.possibilities")}</span></>}</h1>
          <p className="login-story-description">{t("identity.bringModelsKnowledgeAndToolsTogether")}<br/>{t("identity.turnIdeasIntoActionInYour")}</p>
          <ResourceOrbits/>
        </div>
        <footer className="login-story-footer"><span>{t("identity.sharedToolsPersonalWorkspace")}</span><span className="login-footer-coordinate">{t("identity.builtForTeam")}</span></footer>
      </section>

      <section className="login-panel" aria-labelledby="login-title">
        <LanguageSwitcher className="login-language"/>
        <div className="login-form-wrap">
          <span className="login-section-label">{t("identity.awaits")}</span>
          <h2 id="login-title">{t("identity.welcomeBack")}</h2>
          <p className="login-description">{brand.loginCopy ?? t("identity.signInToToContinue", { name: brand.name })}</p>
          {accountOptions && <div className="login-account-options">{accountOptions}</div>}
          <Form<Credentials> name="login" noValidate layout="vertical" requiredMark={false} size="large" disabled={signIn.isPending || busy}
            onFinish={(values) => signIn.mutate(values)}>
            <Form.Item name="email" label={t("identity.workEmail")} rules={[
              { required: true, message: translatedText("identity.enterYourWorkEmail") }, { type: "email", message: translatedText("identity.enterAValidEmailAddress") },
            ]}>
              <Input type="email" inputMode="email" autoComplete="username" placeholder="name@company.com" spellCheck={false}/>
            </Form.Item>
            <Form.Item name="password" label={t("identity.password")} rules={[{ required: true, message: translatedText("identity.enterYourPassword") }]}>
              <Input.Password autoComplete="current-password" placeholder={t("identity.enterYourPassword3")}/>
            </Form.Item>
            {failure && <Alert className="login-error" role="alert" type="error" showIcon title={t("identity.signInFailed")}
              description={<FailureText failure={failure} summary={errorDescription}/>}/>}
            <Button className="login-submit" type="primary" htmlType="submit" loading={signIn.isPending} block aria-busy={signIn.isPending}>
              <span>{signIn.isPending ? t("identity.signingIn") : t("identity.signInToWorkspace")}</span>
              {!signIn.isPending && <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M4 12h15m-6-6 6 6-6 6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"/></svg>}
            </Button>
          </Form>
          <div className="login-invitation">
            <span className="login-invitation-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none"><rect x="3.5" y="5.5" width="17" height="13" rx="2"/><path d="m4 7 8 6 8-6"/></svg></span>
            <div><p>{t("identity.needAnAccount")}</p><span>{t("identity.askYourOrganizationAdministratorForAn")}</span></div>
          </div>
        </div>
        <footer className="login-panel-footer"><span className="login-footer-dot"/>{t("identity.yourTeamYourWorkspace")}</footer>
      </section>
    </main>;
}
