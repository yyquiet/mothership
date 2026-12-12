import { createIdentityModule, type MemberLifecycle } from "@mothership/identity";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { AnyElysia } from "elysia";

let client = 0;

// Large cross-package suites need more than one /24. Invalid IPv4 addresses
// collapse to localhost in Better Auth and share its login rate limit.
function fixtureAddress() {
  const id = client++;
  return `198.18.${Math.floor(id / 250)}.${1 + id % 250}`;
}

/** Creates a dedicated authenticated administrator, organization and subscriber in the integration database. */
export async function enterpriseFixture(db: PostgresJsDatabase, memberLifecycle?: MemberLifecycle, options: { password?: string; organizationName?: string } = {}) {
  const password = options.password ?? "unique integration password";
  const secret = "integration-fixture-local-secret";
  const identity = createIdentityModule({ db, baseURL: "http://localhost", secret, memberLifecycle });
  const email = `enterprise-${crypto.randomUUID()}@example.test`;
  await identity.bootstrapAdmin({ email, name: "Publisher", password });
  const ip = fixtureAddress();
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
  const created = await request(identity.plugin, "/api/organizations", {
    cookie, body: { name: options.organizationName ?? "Enterprise integration" },
  });
  if (!created.ok) throw new Error("Fixture organization failed: " + await created.text());
  const { id: organizationId } = await created.json() as { id: string };
  const subscriber = `subscriber-${crypto.randomUUID()}@example.test`;
  const invitation = await request(identity.plugin, `/api/organizations/${organizationId}/invitations`, {
    cookie, body: { email: subscriber, role: "member" },
  });
  if (!invitation.ok) throw new Error("Fixture invitation failed: " + await invitation.text());
  const { token } = await invitation.json() as { token: string };
  const accepted = await request(identity.plugin, "/api/invitations/accept", {
    body: { token, name: "Subscriber", password },
  });
  if (!accepted.ok) throw new Error("Fixture acceptance failed: " + accepted.status);
  const { id: memberId } = await accepted.json() as { id: string };
  const signInMember = async () => {
    // Separate login clients keep credential throttling from masking session assertions.
    const response = await request(identity.plugin, "/api/auth/sign-in/email", {
      body: { email: subscriber, password }, headers: { "X-Forwarded-For": fixtureAddress() },
    });
    if (!response.ok) throw new Error("Test member sign-in failed: " + response.status);
    return response.headers.getSetCookie().map((line) => line.split(";")[0]).join("; ");
  };
  const actor = await identity.actor(new Headers({ cookie }));
  if (!actor) throw new Error("Missing fixture session");
  return { identity, subscriber, actor, request, cookie, signInMember, scope: { organizationId, memberId } };
}
