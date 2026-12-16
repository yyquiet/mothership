import { expect, test } from "bun:test";
import { createWorkbenchSessions } from "../sessions";

test("handoffs are single-use and workbench sessions cannot cross workspace hosts", () => {
  const sessions = createWorkbenchSessions();
  const first = sessions.issue({ workspaceId: "first", organizationId: "org", identityCookie: "private" });
  expect(sessions.redeem(first!, "second")).toBeNull();
  const session = sessions.redeem(first!, "first");
  expect(session).not.toBeNull();
  expect(sessions.redeem(first!, "first")).toBeNull();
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
  const relay = sessions.redeem(ticket, entry.workspaceId)!;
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
  const redeem = (key: string) => sessions.redeem(key, entry.workspaceId);
  expect(redeem(sessions.issue(entry)!)).toBeTruthy();
  time += 12 * 60 * 60_000 - 1000;
  const first = sessions.issue(entry)!;
  const second = sessions.issue(entry)!;
  expect(redeem(first)).toBeTruthy();
  expect(redeem(second)).toBeNull();
  expect(sessions.pending(second, entry.workspaceId)).not.toBeNull();
  time += 1000;
  expect(redeem(second)).toBeTruthy();
  expect(redeem(second)).toBeNull();
});

test("only the issuing session may release an unused upload proof", () => {
  const sessions = createWorkbenchSessions(), workspaceId = crypto.randomUUID();
  const issue = () => sessions.redeem(sessions.issue({ workspaceId, organizationId:"org", identityCookie:"local" })!, workspaceId)!;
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
  expect(sessions.redeem(first, workspaceId)).toBeNull();
  expect(sessions.redeem(first, "l-" + crypto.randomUUID())).toBeNull();
  const session = sessions.redeem(first, "l-" + originId)!;
  expect(session).toBeTruthy();
  expect(sessions.read(session, workspaceId)).toBeNull();
  expect(sessions.read(session, "l-" + originId)?.workspaceId).toBe(workspaceId);
});
