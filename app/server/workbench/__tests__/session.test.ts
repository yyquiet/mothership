import { expect, test } from "bun:test";
import { createWorkbenchSessions } from "../sessions";

test("handoffs are single-use and workbench sessions cannot cross workspace hosts", async () => {
  const sessions = createWorkbenchSessions();
  const first = sessions.issue({ workspaceId: "first", organizationId: "org", identityCookie: "private" });
  expect(await sessions.redeem(first!, "first", "")).toBeNull();
  const { selector, proof } = sessions.bind(first!, "first")!;
  expect(await sessions.redeem(selector, "first", "wrong")).toBeNull();
  expect(await sessions.redeem(selector, "second", proof)).toBeNull();
  const session = await sessions.redeem(selector, "first", proof);
  expect(session).not.toBeNull();
  expect(await sessions.redeem(selector, "first", proof)).toBeNull();
  expect(sessions.read(session!, "second")).toBeNull();
  expect(sessions.read(session!, "first")?.identityCookie).toBe("private");
});

test("direct sessions and upload proofs do not consume relay capacity or authorize relay cookies", async () => {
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
  const relay = (await sessions.redeem(bound.selector, entry.workspaceId, bound.proof))!;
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

test("a competing relay redemption cannot consume a ticket while the pool is full", async () => {
  let time = 0;
  const sessions = createWorkbenchSessions(() => time, 2);
  const entry = { workspaceId: "workspace", organizationId: "org", identityCookie: "login" };
  const bind = () => sessions.bind(sessions.issue(entry)!, entry.workspaceId)!;
  const redeem = ({ selector, proof }: ReturnType<typeof bind>) => sessions.redeem(selector, entry.workspaceId, proof);
  expect(await redeem(bind())).toBeTruthy();
  time += 12 * 60 * 60_000 - 1000;
  const first = bind();
  const second = bind();
  expect(await redeem(first)).toBeTruthy();
  expect(await redeem(second)).toBeNull();
  expect(sessions.pending(second.selector, entry.workspaceId, second.proof)).not.toBeNull();
  time += 1000;
  expect(await redeem(second)).toBeTruthy();
  expect(await redeem(second)).toBeNull();
});

test("only the issuing session may release an unused upload proof", async () => {
  const sessions = createWorkbenchSessions(), workspaceId = crypto.randomUUID();
  const issue = async () => {
    const { selector, proof } = sessions.bind(sessions.issue({ workspaceId, organizationId: "org", identityCookie: "local" })!, workspaceId)!;
    return (await sessions.redeem(selector, workspaceId, proof))!;
  };
  const owner = await issue(), other = await issue(), upload = crypto.randomUUID();
  const proof = sessions.issueProof(owner, workspaceId, upload)!;
  sessions.releaseProof(other, proof);
  expect(sessions.proofSession(proof, workspaceId, upload)).not.toBeNull();
  sessions.releaseProof(owner, proof);
  expect(sessions.proofSession(proof, workspaceId, upload)).toBeNull();
});

test("a local handoff cannot move to the cloud or to a new origin for the same workbench", async () => {
  const sessions = createWorkbenchSessions();
  const workspaceId = crypto.randomUUID(), originId = crypto.randomUUID();
  const first = sessions.issue({ workspaceId, organizationId: "org", identityCookie: "private",
    localBinding: { workspaceId, organizationId: "org", memberId: "member", userId: "user", workbenchName: "ly-mac", membershipGeneration: crypto.randomUUID(),
      bindingGeneration: 1, originId, credentialEpoch: crypto.randomUUID() } })!;
  expect(sessions.bind(first, workspaceId)).toBeNull();
  expect(sessions.bind(first, "l-" + crypto.randomUUID())).toBeNull();
  const { selector, proof } = sessions.bind(first, "l-" + originId)!;
  const session = (await sessions.redeem(selector, "l-" + originId, proof))!;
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
