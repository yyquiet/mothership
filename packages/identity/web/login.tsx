import { Alert, Button, ConfigProvider, Form, Input } from "antd";
import { useMutation } from "@tanstack/react-query";
import "./login.css";

type Credentials = { email: string; password: string };

/** Shared brand mark for the login masthead and resource illustration. */
function BrandMark() {
  return <svg viewBox="0 0 32 32" fill="none" aria-hidden="true">
    <path d="M5 24V8l11 11L27 8v16" stroke="currentColor" strokeWidth="3" strokeLinejoin="round"/>
    <path d="M11 24v-8m10 8v-8" stroke="currentColor" strokeWidth="3"/>
  </svg>;
}

/** Decorative map of the enterprise resources connected to a member's workspace. */
function ResourceOrbits() {
  return <div className="login-orbits" aria-hidden="true">
    <svg className="login-orbit-lines" viewBox="0 0 560 310" fill="none">
      <ellipse cx="280" cy="155" rx="228" ry="102" transform="rotate(-20 280 155)"/>
      <ellipse cx="280" cy="155" rx="228" ry="102" transform="rotate(20 280 155)"/>
      <ellipse cx="280" cy="155" rx="150" ry="139"/>
      <path d="M0 155h560M280 0v310" strokeDasharray="2 8" opacity=".4"/>
      <circle cx="87" cy="102" r="4" fill="#d7e9b5" stroke="none"/>
      <circle cx="468" cy="218" r="4" fill="#d7e9b5" stroke="none"/>
      <circle cx="280" cy="16" r="3" fill="#6a8d7f" stroke="none"/>
      <circle cx="280" cy="294" r="3" fill="#6a8d7f" stroke="none"/>
    </svg>
    <div className="login-orbit-core"><BrandMark/></div>
    <span className="login-orbit-label login-orbit-model"><span>01</span> 模型</span>
    <span className="login-orbit-label login-orbit-skill"><span>02</span> Skill</span>
    <span className="login-orbit-label login-orbit-mcp"><span>03</span> MCP</span>
    <span className="login-orbit-label login-orbit-agent"><span>04</span> Agent</span>
    <span className="login-orbit-caption">CONNECTED TO YOUR POSSIBILITIES</span>
  </div>;
}

/** Signs in an invited member and lets the application refresh its authenticated view. */
export function LoginPage({ api, onSignedIn }: {
  api: <T>(path: string, method?: string, data?: unknown) => Promise<T>;
  onSignedIn: () => Promise<unknown>;
}) {
  const signIn = useMutation({
    mutationFn: (input: Credentials) => api("/api/auth/sign-in/email", "POST", input),
    onSuccess: onSignedIn,
  });
  const failure = signIn.error;
  const errorDescription = failure && "status" in failure && failure.status === 401
    ? "邮箱或密码不正确，请检查后重试。"
    : failure && "status" in failure && failure.status === 429
      ? "登录尝试过于频繁，请稍后再试。" : failure?.message;
  return <ConfigProvider theme={{
    token: { colorPrimary: "#274f42", colorText: "#203b31", borderRadius: 9,
      fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif' },
  }}>
    <main className="login-page">
      <section className="login-story" aria-label="Mothership 企业 Agent 平台">
        <header className="login-brand"><span className="login-brand-mark"><BrandMark/></span><span>mothership</span></header>
        <div className="login-story-content">
          <p className="login-eyebrow"><span/>为团队而生的 Agent 平台</p>
          <h1>连接每一份能力，<br/>开启更多<span className="login-title-accent">可能。</span></h1>
          <p className="login-story-description">让模型、知识与工具协同，<br/>在专属工作空间里，把想法变成行动。</p>
          <ResourceOrbits/>
        </div>
        <footer className="login-story-footer"><span>共享能力 · 专属空间</span><span className="login-footer-coordinate">BUILT FOR YOUR TEAM ↗</span></footer>
      </section>

      <section className="login-panel" aria-labelledby="login-title">
        <div className="login-form-wrap">
          <span className="login-section-label">YOUR WORKSPACE AWAITS</span>
          <h2 id="login-title">欢迎回来</h2>
          <p className="login-description">登录 Mothership，继续你的下一步。</p>
          <Form<Credentials> name="login" layout="vertical" requiredMark={false} size="large" disabled={signIn.isPending}
            onFinish={(values) => signIn.mutate(values)}>
            <Form.Item name="email" label="工作邮箱" rules={[
              { required: true, message: "请输入工作邮箱" }, { type: "email", message: "请输入有效的邮箱地址" },
            ]}>
              <Input type="email" inputMode="email" autoComplete="username" placeholder="name@company.com" spellCheck={false}/>
            </Form.Item>
            <Form.Item name="password" label="密码" rules={[{ required: true, message: "请输入密码" }]}>
              <Input.Password autoComplete="current-password" placeholder="请输入你的密码"/>
            </Form.Item>
            {failure && <Alert className="login-error" role="alert" type="error" showIcon title="登录未成功" description={errorDescription}/>}
            <Button className="login-submit" type="primary" htmlType="submit" loading={signIn.isPending} block aria-busy={signIn.isPending}>
              <span>{signIn.isPending ? "正在登录…" : "登录工作台"}</span>
              {!signIn.isPending && <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M4 12h15m-6-6 6 6-6 6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"/></svg>}
            </Button>
          </Form>
          <div className="login-invitation">
            <span className="login-invitation-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none"><rect x="3.5" y="5.5" width="17" height="13" rx="2"/><path d="m4 7 8 6 8-6"/></svg></span>
            <div><p>还没有账号？</p><span>请联系组织管理员，获取你的专属邀请。</span></div>
          </div>
        </div>
        <footer className="login-panel-footer"><span className="login-footer-dot"/>你的团队，你的工作空间。</footer>
      </section>
    </main>
  </ConfigProvider>;
}
