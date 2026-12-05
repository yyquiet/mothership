import { createIdentityModule, type MemberLifecycle } from "@mothership/identity";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { AnyElysia } from "elysia";

let client = 20;

/** Creates a dedicated authenticated administrator, organization and subscriber in the integration database. */
export async function enterpriseFixture(db: PostgresJsDatabase, memberLifecycle?: MemberLifecycle, options: { password?: string; organizationName?: string } = {}) {
  const password = options.password ?? "unique integration password";
  const secret = "integration-fixture-local-secret";
  const identity = createIdentityModule({ db, baseURL: "http://localhost", secret, memberLifecycle });
  const email = `enterprise-${crypto.randomUUID()}@example.test`;
  const userId = await identity.bootstrapAdmin({ email, name: "Publisher", password });
  const ip = `192.0.2.${client++}`;
  const request = (app: Pick<AnyElysia, "handle">, path: string, opts: {
    body?: unknown; method?: string; cookie?: string; bearer?: string; headers?: Record<string, string>;
  } = {}) => app.handle(new Request(`http://localhost${path}`, {
    method: opts.method ?? (opts.body === undefined ? "GET" : "POST"),
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    headers: { Origin: "http://localhost", "X-Forwarded-For": ip,
      ...(opts.body === undefined ? {} : { "Content-Type": "application/json" }),
      ...(opts.cookie ? { Cookie: opts.cookie } : {}), ...(opts.bearer ? { Authorization: `Bearer ${opts.bearer}` } : {}), ...opts.headers },
  }));
  const response = await request(identity.plugin, "/api/auth/sign-in/email", { body: { email, password } });
  if (!response.ok) throw new Error("Test admin sign-in failed: " + response.status);
  const cookie = response.headers.getSetCookie().map((line) => line.split(";")[0]).join("; ");
  const { id: organizationId } = await (await request(identity.plugin, "/api/organizations", {
    cookie, body: { name: options.organizationName ?? "Enterprise integration" },
  })).json() as { id: string };
  const subscriber = `subscriber-${crypto.randomUUID()}@example.test`;
  const { token } = await (await request(identity.plugin, `/api/organizations/${organizationId}/invitations`, {
    cookie, body: { email: subscriber, role: "member" },
  })).json() as { token: string };
  const { id: memberId } = await (await request(identity.plugin, "/api/invitations/accept", {
    body: { token, name: "Subscriber", password },
  })).json() as { id: string };
  const signInMember = async () => {
    // Separate login clients keep credential throttling from masking session assertions.
    const response = await request(identity.plugin, "/api/auth/sign-in/email", {
      body: { email: subscriber, password }, headers: { "X-Forwarded-For": `198.51.100.${client++}` },
    });
    if (!response.ok) throw new Error("Test member sign-in failed: " + response.status);
    return response.headers.getSetCookie().map((line) => line.split(";")[0]).join("; ");
  };
  return { identity, subscriber, actor: { userId, email, platformAdmin: true }, request, cookie, signInMember, scope: { organizationId, memberId } };
}
