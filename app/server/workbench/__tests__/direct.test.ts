import { expect, test } from "bun:test";
import type { ActiveDevice, LocalBinding } from "@mothership/workbenches";
import { createDirectAccess } from "../direct";
import { createWorkbenchSessions } from "../sessions";

function fixture(lifetime = 24 * 60 * 60_000) {
  let time = Date.now();
  const expiresAt = new Date(time + lifetime);
  let allowed = true;
  const binding: LocalBinding = {
    workspaceId: crypto.randomUUID(), organizationId: crypto.randomUUID(), memberId: crypto.randomUUID(),
    userId: crypto.randomUUID(), originId: crypto.randomUUID(), bindingGeneration: 1,
    workbenchName: "Mac", membershipGeneration: crypto.randomUUID(), credentialEpoch: crypto.randomUUID(),
  };
  const login = { id: crypto.randomUUID(), tokenDigest: "example" };
  const device: ActiveDevice = { ...binding, direct: { port: 41111 }, dshState: "ready", connectionId: crypto.randomUUID(),
    signal: new AbortController().signal, send() {} };
  const now = () => time;
  const sessions = createWorkbenchSessions(now);
  const host = "l-" + binding.originId;
  const direct = createDirectAccess(sessions, {
    current: () => device,
    authorize: async (_binding, _login, verified) => {
      if (allowed) verified(expiresAt);
      return allowed;
    },
    origin: () => "https://" + host + ".example.org",
  }, now);
  const issue = () => direct.issue(binding, login, "login=example", device)!;
  return { device, binding, login, direct, sessions, host, issue, expiresAt, revoke() { allowed = false; }, advance(ms: number) { time += ms; } };
}

test("direct handoffs require the original device, login, binding and cookie confirmation", async () => {
  const { device, binding, login, direct, sessions, host, issue, revoke } = fixture();
  const { ticket, operationId } = issue();
  expect(sessions.redeem(ticket, host)).toBeNull();
  expect(direct.operation(binding, { ...login, id: "other" }, operationId, true)).toBeNull();
  expect(direct.operation({ ...binding, bindingGeneration: 2 }, login, operationId, true)).toBeNull();
  expect((await direct.request({ ...device, connectionId: "wrong" }, "redeem", ticket)).status).toBe(401);
  const result = await direct.request(device, "redeem", ticket);
  expect(result.status).toBe(200);
  expect((await direct.request(device, "redeem", ticket)).status).toBe(401);
  const session = result.session!;
  expect(sessions.read(session, host)).toBeNull();
  expect((await direct.request(device, "proxy", session)).status).toBe(401);
  expect((await direct.request(device, "confirm", session)).status).toBe(200);
  expect(direct.operation(binding, login, operationId, true)).toBe("confirmed");
  const proxy = await direct.request(device, "proxy", session);
  expect(proxy.proxyOrigin).toBe("https://" + host + ".example.org");
  const internal = direct.consume(proxy.permit!, host)!;
  expect(sessions.read(internal, host)).toBeNull();
  expect(sessions.direct.read(internal, host)?.login).toEqual(login);
  expect(direct.consume(proxy.permit!, host)).toBeNull();
  const previous = await direct.request(device, "proxy", session);
  device.connectionId = crypto.randomUUID();
  expect(direct.consume(previous.permit!, host)).toBeNull();
  expect((await direct.request(device, "check", session)).status).toBe(200);
  revoke();
  expect((await direct.request(device, "check", session)).status).toBe(401);
  expect(sessions.direct.read(internal, host)).toBeNull();
});

test("the original login bounds the direct session even after successful rechecks", async () => {
  const { device, direct, sessions, issue, host, expiresAt, advance } = fixture(15_000);
  const grant = await direct.request(device, "redeem", issue().ticket);
  expect(grant.expiresAt).toBe(expiresAt.getTime());
  const session = grant.session!;
  const confirmation = await direct.request(device, "confirm", session);
  expect(confirmation.expiresAt).toBe(expiresAt.getTime());
  const permit = await direct.request(device, "proxy", session);
  const key = direct.consume(permit.permit!, host)!;
  advance(14_999);
  expect((await direct.request(device, "check", session)).status).toBe(200);
  expect(sessions.direct.read(key, host)).not.toBeNull();
  advance(1);
  expect((await direct.request(device, "check", session)).status).toBe(401);
  expect(sessions.direct.read(key, host)).toBeNull();
});

test("multiple tabs share one session only under the same original login", async () => {
  const { device, binding, login, direct, issue } = fixture();
  const first = issue();
  const second = issue();
  expect(second.loginRef).toBe(first.loginRef);
  expect(direct.issue(binding, { ...login, id: "new" }, "login=new", device)?.loginRef).not.toBe(first.loginRef);
  const open = async (ticket: string) => {
    const { session } = await direct.request(device, "redeem", ticket);
    const confirmation = await direct.request(device, "confirm", session!);
    expect(confirmation.status).toBe(200);
    expect(await direct.request(device, "confirm", session!)).toEqual(confirmation);
    return confirmation.session;
  };
  const previous = await open(first.ticket);
  expect(await open(second.ticket)).toBe(previous);
});

test("cancellation wins over late browser confirmation, expired handoffs cannot be recovered", async () => {
  const { device, binding, login, direct, issue, advance } = fixture();
  const { ticket, operationId } = issue();
  const { session } = await direct.request(device, "redeem", ticket);
  const confirming = direct.request(device, "confirm", session!);
  expect(direct.operation(binding, login, operationId, true)).toBe("cancelled");
  expect((await confirming).status).toBe(401);
  expect((await direct.request(device, "check", session!)).status).toBe(401);
  const next = issue();
  advance(60_001);
  expect((await direct.request(device, "redeem", next.ticket)).status).toBe(401);
});
