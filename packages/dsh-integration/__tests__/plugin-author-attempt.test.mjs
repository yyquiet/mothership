import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { workbenchReply } from "./workbench-reply.mjs";

async function attempt(opts = {}) {
  const { createSubmissionAttempt } = await import("../image/plugins/author-attempt.mjs").catch(() => ({}));
  expect(typeof createSubmissionAttempt).toBe("function");
  const calls = [],
    keys = new Map(),
    records = new Map(),
    submissionId = randomUUID(),
    preview = { projectId: "workspace/p", sha256: "f".repeat(64), size: 45 };
  let lose = opts.lostIntent,
    lostPut = opts.lostPut;
  const api = {
    async intent(body) {
      calls.push(["intent", body.idempotencyKey]);
      const old = keys.get(body.idempotencyKey);
      if (old) return { ...records.get(old), token: null };
      const row = {
        id: randomUUID(),
        status: "uploading",
        claimed: false,
        submissionId: null,
        expiresAt: new Date(Date.now() + 60000).toISOString(),
      };
      keys.set(body.idempotencyKey, row.id);
      records.set(row.id, row);
      if (lose) {
        lose = false;
        throw Error("disconnected");
      }
      return { ...row, token: "t".repeat(43) };
    },
    async uploadStatus(id) {
      return { ...records.get(id) };
    },
    async abandon(id) {
      calls.push(["abandon", id]);
      const row = records.get(id);
      if (row.claimed) throw { status: 409 };
      row.status = "invalid";
      return { ...row };
    },
  };
  const remote = async (method, input) => {
    calls.push([method, input.auth?.id, input.auth?.token]);
    const row = records.get(input.auth.id);
    if (opts.changed) return { changed: { ...preview, sha256: "e".repeat(64) } };
    row.claimed = true;
    if (lostPut) {
      lostPut = false;
      throw Error("lost PUT receipt");
    }
    row.status = "ready";
    row.submissionId = submissionId;
    return { submissionId };
  };
  return {
    flow: createSubmissionAttempt({ api, remote, preview, fields: { name: "n", notes: "notes", resourceId: null } }),
    calls,
    records,
    submissionId,
  };
}
test("replays the lost first intent and abandons its unclaimed id before issuing a new key", async () => {
  const x = await attempt({ lostIntent: true });
  await expect(x.flow.run()).rejects.toThrow();
  expect(x.flow.stage).toBe("创建上传意图");
  expect(x.flow.operationId).toBe(x.calls[0][1]);
  expect((await x.flow.run()).submissionId).toBe(x.submissionId);
  expect(x.calls.map((c) => c[0])).toEqual(["intent", "intent", "abandon", "intent", "upload"]);
  expect(x.calls[0][1]).toBe(x.calls[1][1]);
  expect(x.calls[3][1]).not.toBe(x.calls[1][1]);
});
test("a claimed uncertain write reconciles the same id and token without sending replacement bytes", async () => {
  const x = await attempt({ lostPut: true });
  await expect(x.flow.run()).rejects.toThrow();
  expect((await x.flow.run()).submissionId).toBe(x.submissionId);
  expect(x.calls.map((c) => c[0])).toEqual(["intent", "upload", "reconcile"]);
  expect(x.calls[1][1]).toBe(x.calls[2][1]);
});
test("a confirmed composition uses the original upload/reconcile protocol and pins its input across edits", async () => {
  const { createSubmissionAttempt } = await import("../image/plugins/author-attempt.mjs");
  const composition = { target: { packageName: "@team/suite", packageVersion: "1.0.0" }, sources: [{ projectId: "workspace/a", entryIds: ["a"] }] };
  const id = randomUUID(), submissionId = randomUUID(), calls = [];
  let claimed = false, ready = false;
  const flow = createSubmissionAttempt({ preview: { compositionInput: composition, sha256: "a".repeat(64), size: 12 }, fields: { name: "custom" },
    api: { intent: async () => ({ id, token: "A".repeat(43) }), uploadStatus: async () => ({ status: ready ? "ready" : "uploading", claimed, submissionId: ready ? submissionId : null }) },
    remote: async (method, input) => { calls.push([method, input]); if (!claimed) { claimed = true; throw Error("lost receipt"); } ready = true; return { submissionId }; },
  });
  composition.sources[0].entryIds.push("unconfirmed");
  await expect(flow.run()).rejects.toThrow("lost receipt");
  expect((await flow.run()).submissionId).toBe(submissionId);
  expect(calls.map(row => row[0])).toEqual(["upload", "reconcile"]);
  expect(calls[0][1].composition.sources[0].entryIds).toEqual(["a"]);
  expect(calls[1][1].auth).toEqual(calls[0][1].auth);
});
test("changed sources abandon the old confirmation; an expired intent requires a fresh confirmation", async () => {
  const x = await attempt({ changed: true });
  expect((await x.flow.run()).changed.sha256).toBe("e".repeat(64));
  expect(x.calls.at(-1)[0]).toBe("abandon");
  const expired = await attempt({ lostPut: true });
  await expect(expired.flow.run()).rejects.toThrow();
  [...expired.records.values()][0].status = "expired";
  await expect(expired.flow.run()).rejects.toMatchObject({ status: 410 });
  expect(expired.calls.map((c) => c[0])).toEqual(["intent", "upload"]);
});
test("cancel reconciles a claimed write and reports its frozen submission", async () => {
  const x = await attempt({ lostPut: true });
  await expect(x.flow.run()).rejects.toThrow();
  expect((await x.flow.cancel())?.submissionId).toBe(x.submissionId);
  expect(x.calls.map((c) => c[0])).toEqual(["intent", "upload", "reconcile"]);
});

test("a definitive intent rejection leaves the author free to close and select another package", async () => {
  const { createSubmissionAttempt } = await import("../image/plugins/author-attempt.mjs");
  let requests = 0;
  const flow = createSubmissionAttempt({
    preview: {},
    fields: {},
    api: {
      async intent() {
        requests++;
        throw { status: 409 };
      },
    },
  });
  await expect(flow.run()).rejects.toMatchObject({ status: 409 });
  await flow.cancel();
  expect(requests).toBe(1);
});

test("author client pins its original gateway binding across intent, status and abandon", async () => {
  const { createMarketApi } = await import("../image/plugins/api.mjs");
  const id = crypto.randomUUID();
  let activeBinding = "author-one";
  const status = {
    id,
    status: "uploading",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    claimed: false,
    submissionId: null,
  };
  const seen = [];
  const api = createMarketApi(async (url, init) => {
    const expected = new Headers(init.headers).get("x-mothership-plugin-binding");
    if (expected && expected !== activeBinding) return new Response(null, { status: 401 });
    seen.push(url);
    return workbenchReply(
      url.endsWith("/submissions")
        ? []
        : url.endsWith("/abandon")
          ? { ...status, status: "invalid" }
          : init.method === "POST"
            ? { ...status, token: "A".repeat(43) }
            : status,
      { headers: { "x-mothership-plugin-binding": activeBinding } },
    );
  });
  expect(typeof api.intent).toBe("function");
  await api.submissions();
  expect((await api.intent({ idempotencyKey: crypto.randomUUID() })).id).toBe(id);
  expect((await api.uploadStatus(id)).claimed).toBe(false);
  expect((await api.abandon(id)).status).toBe("invalid");
  activeBinding = "author-two";
  await expect(api.uploadStatus(id)).rejects.toMatchObject({ status: 401 });
  expect(seen).toHaveLength(4);
});

test("an eleven-minute fast browser still reconciles a server-confirmed active claim", async () => {
  const x = await attempt({ lostPut: true });
  await expect(x.flow.run()).rejects.toThrow("lost PUT receipt");
  const realNow = Date.now;
  try {
    Date.now = () => realNow() + 11 * 60_000;
    expect((await x.flow.run()).submissionId).toBe(x.submissionId);
    expect(x.calls.map((c) => c[0])).toEqual(["intent", "upload", "reconcile"]);
    expect(x.calls[1].slice(1)).toEqual(x.calls[2].slice(1));
  } finally {
    Date.now = realNow;
  }
});

test("hiding an issued attempt keeps its draft through pending abandonment and discards only the closed operation", async () => {
  const { settleHiddenAuthorAttempt } = await import("../image/plugins/author-attempt.mjs");
  let release;
  const acknowledgement = new Promise((resolve) => {
    release = resolve;
  });
  const old = { cancel: () => acknowledgement };
  const fields = {
    recordId: "rejected-source",
    name: "edited name",
    notes: "edited notes",
    chosen: { projectId: "workspace/p" },
  };
  const draft = { ...fields, attempt: old };
  const waiting = settleHiddenAuthorAttempt(draft, old);
  expect(draft.settling).toBe(waiting);
  expect(settleHiddenAuthorAttempt(draft, old)).toBe(waiting);
  expect(draft.attempt).toBe(old);
  release({ closed: true });
  await waiting;
  expect(draft).toEqual(fields);
});

test("an uncertain hidden operation keeps the original attempt and only a verified submission clears the draft", async () => {
  const { settleHiddenAuthorAttempt } = await import("../image/plugins/author-attempt.mjs");
  const x = await attempt({ lostPut: true });
  await expect(x.flow.run()).rejects.toThrow();
  const unresolved = { cancel: () => Promise.reject({ status: 503 }) };
  const draft = { notes: "retain me", attempt: unresolved };
  await settleHiddenAuthorAttempt(draft, unresolved);
  expect(draft).toEqual({ notes: "retain me", attempt: unresolved });
  draft.attempt = x.flow;
  expect((await settleHiddenAuthorAttempt(draft, x.flow)).submissionId).toBe(x.submissionId);
  expect(draft).toEqual({});
});

test("a confirmed intent freezes source metadata independently of later Git refreshes", async () => {
  const { createSubmissionAttempt } = await import("../image/plugins/author-attempt.mjs");
  const sources = [{ projectId: "workspace/one", commit: "a".repeat(40), push: "not-pushed" }];
  let sent;
  const flow = createSubmissionAttempt({ preview: { packageName: "one", packageVersion: "1.0.0" }, fields: { name: "One", sourceCode: sources },
    api: { intent: async body => { sent = body; return { id: "intent", token: "token" }; }, uploadStatus: async () => ({ status: "ready", submissionId: "frozen" }) }, remote() { throw Error("unexpected upload"); } });
  sources[0].commit = "b".repeat(40); sources[0].push = "pushed";
  await flow.run();
  expect(sent.sourceCode).toEqual([{ projectId: "workspace/one", commit: "a".repeat(40), push: "not-pushed" }]);
});

test.each([401, 403])("hidden status check drops the draft and recovery credential at %d headers", async status => {
  const { createSubmissionAttempt, settleHiddenAuthorAttempt } = await import("../image/plugins/author-attempt.mjs");
  const { createMarketApi } = await import("../image/plugins/api.mjs");
  const { createMarketState } = await import("../image/plugins/state.mjs");
  const id = randomUUID(), requestId = randomUUID();
  const headers = { "x-mothership-plugin-binding": "author" };
  let stream, checks = 0, writes = 0;
  const api = createMarketApi(async (url, init) => {
    if (url.endsWith("/submissions")) return workbenchReply([], { headers });
    if (init.method === "POST") {
      writes++;
      return workbenchReply({ id, status: "uploading", claimed: false, token: "a".repeat(43),
        expiresAt: new Date().toISOString(), submissionId: null }, { headers });
    }
    if (++checks === 1) throw Error("lost status");
    return new Response(new ReadableStream({ start(controller) { stream = controller; } }),
      { status, headers: { "Content-Type": "application/json", "X-Request-Id": requestId } });
  });
  await api.submissions();
  const flow = createSubmissionAttempt({ api, preview: { packageName: "weekly" }, fields: { notes: "private" } });
  const draft = { notes: "private", attempt: flow, chosen: { projectId: "private" } };
  await expect(flow.run()).rejects.toThrow("lost status");
  await settleHiddenAuthorAttempt(draft, flow);
  expect(Object.keys(draft)).toEqual(["denied"]);
  expect(draft.denied.status).toBe(status);
  const state = createMarketState();
  state.denialHandler()(draft.denied);
  expect(state.getSnapshot().denied).toBe(true);
  if (status === 403) {
    expect(state.getSnapshot().denialPending).toBe(true);
    stream.enqueue(new TextEncoder().encode(JSON.stringify({ requestId, error: { code: "SUBMISSION_DENIED", message: "private" } })));
    stream.close();
    await draft.denied.denial;
    expect(state.getSnapshot()).toEqual({ denied: true,
      denial: { code: "submission-denied", wireCode: "SUBMISSION_DENIED", requestId } });
  } else expect(state.getSnapshot()).toEqual({ denied: true });
  expect([writes, checks]).toEqual([1, 2]);
});

test("late hidden rejection belongs only to the original draft and connection", async () => {
  const { settleHiddenAuthorAttempt } = await import("../image/plugins/author-attempt.mjs");
  const { createMarketState } = await import("../image/plugins/state.mjs");
  const state = createMarketState();
  const previous = state.denialHandler();
  const check = Promise.withResolvers();
  const old = { cancel: () => check.promise };
  const draft = { attempt: old, notes: "old" };
  const waiting = settleHiddenAuthorAttempt(draft, old);
  state.reset();
  await state.read("list", async () => ["new"]);
  check.reject({ status: 403, code: "maintainer-required" });
  await waiting;
  expect(previous(draft.denied)).toBe(false);
  expect(state.getSnapshot().list.data).toEqual(["new"]);
  const next = { notes: "new", attempt: {} };
  const replaced = { attempt: old };
  const late = settleHiddenAuthorAttempt(replaced, old);
  Object.assign(replaced, next);
  await late;
  expect(replaced).toEqual(next);
});
