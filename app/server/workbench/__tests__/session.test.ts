import { expect, test } from "bun:test";
import { createWorkbenchSessions } from "../sessions";

test("handoffs are single-use and workbench sessions cannot cross workspace hosts", () => {
  const sessions = createWorkbenchSessions();
  const first = sessions.issue({ workspaceId: "first", organizationId: "org", identityCookie: "private" });
  expect(sessions.redeem(first!, "first", "")).toBeNull();
  const { selector, proof } = sessions.bind(first!, "first")!;
  expect(sessions.redeem(selector, "first", "wrong")).toBeNull();
  expect(sessions.redeem(selector, "second", proof)).toBeNull();
  const session = sessions.redeem(selector, "first", proof);
  expect(session).not.toBeNull();
  expect(sessions.redeem(selector, "first", proof)).toBeNull();
  expect(sessions.read(session!, "second")).toBeNull();
  expect(sessions.read(session!, "first")?.identityCookie).toBe("private");
});

test("direct sessions and upload proofs do not consume relay capacity or authorize relay cookies", () => {
  const sessions = createWorkbenchSessions(Date.now, 1);
  const entry = { workspaceId: "workspace", organizationId: "org", identityCookie: "login" };
  const expires = Date.now() + 60_000;
  const local = sessions.direct.create(entry, expires)!;
  expect(local).toBeTruthy();
  expect(sessions.direct.create(entry, expires)).toBeNull();
  expect(sessions.read(local, entry.workspaceId)).toBeNull();
  const proof = sessions.direct.issueProof(local, entry.workspaceId, "one")!;
  expect(sessions.proofSession(proof, entry.workspaceId, "one")).not.toBeNull();
  const ticket = sessions.issue(entry)!;
  const bound = sessions.bind(ticket, entry.workspaceId)!;
  const relay = sessions.redeem(bound.selector, entry.workspaceId, bound.proof)!;
  expect(relay).toBeTruthy();
  expect(sessions.direct.read(relay, entry.workspaceId)).toBeNull();
  expect(sessions.issue(entry)).toBeNull();
  const relayProof = sessions.issueProof(relay, entry.workspaceId, "two")!;
  expect(relayProof).toBeTruthy();
  sessions.direct.revoke(local);
  expect(sessions.proofSession(proof, entry.workspaceId, "one")).toBeNull();
  expect(sessions.proofSession(relayProof, entry.workspaceId, "two")).not.toBeNull();
  expect(sessions.direct.create(entry, expires)).toBeTruthy();
});

test("a competing relay redemption cannot consume a ticket while the pool is full", () => {
  let time = 0;
  const sessions = createWorkbenchSessions(() => time, 2);
  const entry = { workspaceId: "workspace", organizationId: "org", identityCookie: "login" };
  const bind = () => sessions.bind(sessions.issue(entry)!, entry.workspaceId)!;
  const redeem = ({ selector, proof }: ReturnType<typeof bind>) => sessions.redeem(selector, entry.workspaceId, proof);
  expect(redeem(bind())).toBeTruthy();
  time += 12 * 60 * 60_000 - 1000;
  const first = bind();
  const second = bind();
  expect(redeem(first)).toBeTruthy();
  expect(redeem(second)).toBeNull();
  expect(sessions.pending(second.selector, entry.workspaceId, second.proof)).not.toBeNull();
  time += 1000;
  expect(redeem(second)).toBeTruthy();
  expect(redeem(second)).toBeNull();
});

test("only the issuing session may release an unused upload proof", () => {
  const sessions = createWorkbenchSessions(), workspaceId = crypto.randomUUID();
  const issue = () => {
    const { selector, proof } = sessions.bind(sessions.issue({ workspaceId, organizationId: "org", identityCookie: "local" })!, workspaceId)!;
    return sessions.redeem(selector, workspaceId, proof)!;
  };
  const owner = issue(), other = issue(), upload = crypto.randomUUID();
  const proof = sessions.issueProof(owner, workspaceId, upload)!;
  sessions.releaseProof(other, proof);
  expect(sessions.proofSession(proof, workspaceId, upload)).not.toBeNull();
  sessions.releaseProof(owner, proof);
  expect(sessions.proofSession(proof, workspaceId, upload)).toBeNull();
});

test("a local handoff cannot move to the cloud or to a new origin for the same workbench", () => {
  const sessions = createWorkbenchSessions();
  const workspaceId = crypto.randomUUID(), originId = crypto.randomUUID();
  const first = sessions.issue({ workspaceId, organizationId: "org", identityCookie: "private",
    localBinding: { workspaceId, organizationId: "org", memberId: "member", userId: "user", workbenchName: "ly-mac", membershipGeneration: crypto.randomUUID(),
      bindingGeneration: 1, originId, credentialEpoch: crypto.randomUUID() } })!;
  expect(sessions.bind(first, workspaceId)).toBeNull();
  expect(sessions.bind(first, "l-" + crypto.randomUUID())).toBeNull();
  const { selector, proof } = sessions.bind(first, "l-" + originId)!;
  const session = sessions.redeem(selector, "l-" + originId, proof)!;
  expect(session).toBeTruthy();
  expect(sessions.read(session, workspaceId)).toBeNull();
  expect(sessions.read(session, "l-" + originId)?.workspaceId).toBe(workspaceId);
});

test("browser binding consumes the original ticket once and keeps its deadline", () => {
  let time = 0;
  const sessions = createWorkbenchSessions(() => time, 1);
  const ticket = sessions.issue({ workspaceId: "one", organizationId: "org", identityCookie: "private" })!;
  time = 59000;
  expect(sessions.bind(ticket, "other")).toBeNull();
  const { selector, proof } = sessions.bind(ticket, "one")!;
  expect(sessions.bind(ticket, "one")).toBeNull();
  expect(sessions.bind(selector, "one")).toBeNull();
  expect(sessions.pending(selector, "other", proof)).toBeNull();
  expect(sessions.pending(selector, "one", ticket)).toBeNull();
  expect(sessions.pending(selector, "one", proof)).not.toBeNull();
  time = 60000;
  expect(sessions.pending(selector, "one", proof)).toBeNull();
});
