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
