import { expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { policyForReply, policyRequests, startPolicySync, workspaceDenial } from "../image/plugin-policy.mjs";
const hash = (items) => createHash("sha256").update(JSON.stringify(items)).digest("hex");
const items = ["a", "b"].map((c) => ({
  resourceId: c.repeat(8) + "-0000-0000-0000-000000000001",
  versionId: randomUUID(),
}));
const request = { format: 1, generation: 12, items, requestDigest: hash(items) };
const decisions = items.map((x) => ({ ...x, allowed: false, reason: "dependency" }));
const reply = { ...request, complete: true, items: decisions, policyDigest: hash(decisions) };
test("a complete matching bound policy is accepted regardless of returned item order", async () => {
  const reversed = { ...reply, items: [...decisions].reverse() };
  expect(policyForReply(null, request, reversed)).toEqual(reversed);
});
test("unknown or malformed results preserve the last complete verdict", async () => {
  const previous = { allowed: false };
  for (const invalid of [
    null,
    "<html>",
    {},
    { ...reply, items: null },
    { ...reply, complete: false },
    { ...reply, generation: 11 },
    { ...reply, requestDigest: "0".repeat(64) },
    { ...reply, policyDigest: "0".repeat(64) },
    { ...reply, items: decisions.slice(1) },
    { ...reply, items: [decisions[0], decisions[0]] },
    { ...reply, items: [decisions[0], null] },
    { ...reply, items: [decisions[0], { ...decisions[1], versionId: randomUUID() }] },
  ])
    expect(policyForReply(previous, request, invalid)).toBe(previous);
});
test("only the structured JSON workspace denial is authoritative", async () => {
  const binding = { workspaceId: randomUUID(), instanceId: randomUUID() };
  const body = { requestId: randomUUID(), error: { code: "PLUGIN_WORKSPACE_DENIED", message: "Denied", details: { binding } } };
  expect(await workspaceDenial(Response.json(body, { status: 403 }))).toEqual({ code: "PLUGIN_WORKSPACE_DENIED", binding });
  for (const response of [
    new Response(JSON.stringify(body), { status: 403 }),
    Response.json(body, { status: 401 }),
    Response.json(body.error, { status: 403 }),
    Response.json({ ...body, data: null }, { status: 403 }),
    Response.json({ message: "Forbidden" }, { status: 403 }),
    new Response("<html>Forbidden</html>", { status: 403 }),
  ])
    expect(await workspaceDenial(response)).toBeNull();
});
test("stopping a live poll aborts the outstanding request and drops queued native work", async () => {
  const lifetime = new AbortController();
  let count = 0,
    aborted = false;
  const wake = startPolicySync(
    async (signal) => {
      count++;
      await new Promise((resolve) =>
        signal.addEventListener(
          "abort",
          () => {
            aborted = true;
            resolve();
          },
          { once: true },
        ),
      );
    },
    lifetime.signal,
    10,
  );
  wake();
  await Bun.sleep(25);
  expect(count).toBe(1);
  lifetime.abort();
  wake();
  await Bun.sleep(30);
  expect(aborted).toBe(true);
  expect(count).toBe(1);
});
test("more than 128 installed versions produce separate canonical complete requests without truncation", async () => {
  const rows = Array.from({ length: 129 }, () => ({ resourceId: randomUUID(), active: { versionId: randomUUID() } }));
  const groups = policyRequests(rows, 7);
  expect(groups.map((g) => g.items.length)).toEqual([128, 1]);
  expect(groups.flatMap((g) => g.items.map((x) => x.resourceId))).toEqual(rows.map((x) => x.resourceId).sort());
  for (const group of groups)
    expect(group).toMatchObject({ format: 1, generation: 7, requestDigest: hash(group.items) });
});
