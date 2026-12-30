import { expect, test } from "bun:test";
import { submissionDrafts } from "../image/plugins/submission-draft.mjs";
import { submissionController } from "../image/plugins/submission-controller.mjs";

function setup() {
  const host = submissionDrafts((id) => id === "s"),
    page = crypto.randomUUID(),
    controller = new AbortController();
  const mock = {
    preview: async () => ({
      packageName: "foo",
      projectId: "workspace",
      packageVersion: "1.0.0",
      sha256: "1".repeat(64),
      name: "Foo",
    }),
  };
  const api = { submissions: async () => [], target: async () => ({ resourceId: null }) };
  const remote = async (method, args) =>
    method === "draft"
      ? Promise.resolve(host.browser({ ...args, binding: "b".repeat(64) }, mock, controller.signal)).then((result) => {
          if (mock.loseReply === args.action) {
            delete mock.loseReply;
            throw { transport: true };
          }
          return result;
        })
      : method === "preview"
        ? mock.preview()
        : [];
  const client = submissionController({ sessionId: "s", page, api, remote, notify: () => {}, reveal: () => {} });
  const call = async (action, args = {}) => {
    const response = host.run("s", "call", action, args, controller.signal, () => {});
    await client.handle("call");
    return response;
  };
  return { mock, call, client, host, api, remote };
}
test("read-only lookup has no draft, user edits supersede pending tool results and frozen fields cannot change", async () => {
  const { client, call, mock, host } = setup();
  expect((await call("get", { packageName: "foo" })).id).toBeUndefined();
  const opened = await call("open", { projectId: "workspace", notes: "draft" });
  expect(opened.status).toBe("ready");
  const before = client.memory;
  const preview = mock.preview;
  let start, done;
  const started = new Promise((resolve) => (start = resolve));
  mock.preview = async () => {
    start();
    await new Promise((resolve) => (done = resolve));
    return preview();
  };
  const checking = call("check", { id: opened.id, revision: opened.revision });
  await started;
  before.notes = "human";
  client.changed();
  done();
  expect((await checking).status).toBe("blocked");
  const latest = await call("get");
  expect(latest.notes).toBe("human");
  mock.preview = preview;
  const refreshed = await call("check", { id: latest.id, revision: latest.revision });
  expect(refreshed.status).toBe("ready");
  expect(refreshed.notes).toBe("human");
  await client.freeze();
  expect((await host.run("s", "call", "update", opened, new AbortController().signal)).status).toBe("busy");
  await client.release();
  await client.close();
  expect((await host.run("s", "call", "check", opened, new AbortController().signal)).status).toBe("stale");
});

test("reconnect reconciles lost save, freeze and release replies without retrying submission", async () => {
  const { client, call, mock } = setup();
  await call("open", { projectId: "workspace", notes: "draft" });
  mock.loseReply = "save";
  client.memory.notes = "edited";
  client.changed();
  await client.ping();
  expect(client.error).toBeFalsy();
  expect((await call("get")).notes).toBe("edited");
  mock.loseReply = "freeze";
  await expect(client.freeze()).rejects.toEqual({ transport: true });
  await client.ping();
  expect((await call("get")).notes).toBe("edited");
  await client.freeze();
  mock.loseReply = "release";
  await expect(client.release()).rejects.toEqual({ transport: true });
  await client.ping();
  expect(client.error).toBeFalsy();
  client.memory.notes = "new edit";
  client.changed();
  await client.ping();
  expect((await call("get")).notes).toBe("new edit");
  await client.close();
});

test("a lost agent response restores the acknowledged preview on reconnect", async () => {
  const { client, call, mock } = setup();
  mock.loseReply = "finish";
  const result = await call("open", { projectId: "workspace", notes: "review" });
  expect(result.status).toBe("ready");
  await client.ping();
  expect(client.memory.notes).toBe("review");
  expect(client.memory.step).toBe(3);
  await client.freeze();
  await client.close();
});

test("a denied target lookup preserves the other plugin's draft", async () => {
  const { client, call, api } = setup();
  const open = await call("open", { projectId: "workspace", notes: "preserve" });
  api.target = async () => {
    throw { status: 403, code: "maintainer-required" };
  };
  expect((await call("get", { packageName: "other" })).status).toBe("blocked");
  expect(client.memory.notes).toBe("preserve");
  expect((await call("get")).id).toBe(open.id);
  await client.close();
});

test("a delayed close cannot delete a replacement draft", async () => {
  const { host, client, api, remote } = setup();
  await client.start();
  let release;
  const previousClose = new Promise((resolve) => (release = resolve)).then(() => client.close());
  const second = submissionController({
    sessionId: "s",
    page: crypto.randomUUID(),
    api,
    remote,
    previousClose,
    notify: () => {},
    reveal: () => {},
  });
  const start = second.start();
  await Bun.sleep(5);
  expect(second.memory.open).toBeUndefined();
  release();
  await start;
  await second.ping();
  expect(second.error).toBeUndefined();
  expect(second.memory.open).toBe(true);
  host.dispose();
});

test("clearing a previous diagnostic during manual recheck cannot stale the successful inspection", async () => {
  const { client, call, mock } = setup();
  const preview = mock.preview;
  mock.preview = async () => {
    throw { code: "missing-entry" };
  };
  expect((await call("open", { projectId: "workspace", notes: "release" })).status).toBe("blocked");
  mock.preview = async () => {
    await Bun.sleep(10);
    return preview();
  };
  const checked = client.remote("preview", { projectId: "workspace" }, new AbortController().signal);
  client.memory.issues = [];
  client.changed();
  expect((await checked).packageName).toBe("foo");
  await client.close();
});

test("an opaque native draft denial rechecks submission permission", async () => {
  const { callPluginHost } = await import("../image/plugins/rpc.mjs");
  const connection = {
    rpc: {
      call: async () => {
        throw Error("transport");
      },
    },
  };
  const api = {
    installed: async () => [],
    authorTargets: async () => {
      throw { status: 403 };
    },
  };
  await expect(callPluginHost(connection, api, "author", { method: "draft" })).rejects.toEqual({ status: 403 });
});

function anotherPage({ api, remote }) {
  return submissionController({ sessionId: "s", page: crypto.randomUUID(), api, remote, notify() {}, reveal() {} });
}
test("continue here restores a checked draft and protects manual notes without a second tool call", async () => {
  const setupA = setup();
  const { client, call, mock } = setupA;
  const draft = await call("open", { projectId: "workspace", notes: "draft", changes: "summary" });
  expect((await call("check", { id: draft.id, revision: draft.revision })).status).toBe("ready");
  client.memory.notes = "edited by author";
  client.changed();
  await client.ping();
  const next = anotherPage(setupA);
  await next.start();
  expect(next.error?.code).toBe("draft-in-use");
  let count = 0;
  const preview = mock.preview;
  mock.preview = async () => { count++; return preview(); };
  await Promise.all([next.resume(), next.resume()]);
  expect(count).toBe(1);
  expect(next.error).toBeFalsy();
  expect(next.memory).toMatchObject({ existing: "workspace", step: 3, name: "Foo", notes: "edited by author", changes: "summary" });
  expect(next.memory.manual).toContain("notes");
  await client.ping();
  expect(client.error?.code).toBe("draft-in-use");
  await client.close();
  await next.freeze();
  await next.release();
  await next.close();
});

test("takeover refreshes changed bytes, and a closed draft can be reopened here", async () => {
  const setupA = setup();
  await setupA.call("open", { projectId: "workspace", notes: "keep", changes: "old bytes" });
  const next = anotherPage(setupA);
  await next.start();
  const preview = setupA.mock.preview;
  setupA.mock.preview = async () => ({ ...await preview(), sha256: "2".repeat(64) });
  await next.resume();
  expect(next.memory.notes).toBe("keep");
  expect(next.memory.changes).toBeUndefined();
  expect(next.memory.chosen.sha256).toBe("2".repeat(64));
  const last = anotherPage(setupA);
  await last.start();
  await next.close();
  await last.resume();
  expect(last.error).toBeFalsy();
  expect(last.memory.open).toBe(true);
  expect(last.memory.chosen).toBeFalsy();
  await last.close();
});

async function interrupted() {
  const a = setup();
  await a.call("open", { projectId: "workspace", notes: "review" });
  await a.client.freeze();
  const b = anotherPage(a);
  await b.start();
  expect(b.error?.code).toBe("draft-submitting");
  const auth = { id: crypto.randomUUID(), token: "private" };
  const upload = () => a.client.remote("upload", { auth });
  return { ...a, b, auth, upload };
}

test("discard clears a stuck confirmation and fences a late upload from the lost page", async () => {
  const { b, upload } = await interrupted();
  await b.checkSubmission();
  expect(b.confirmDiscard).toBeTruthy();
  await b.discard();
  expect(b.error).toBeFalsy();
  expect(b.memory).toEqual({ open: true });
  await expect(upload()).rejects.toThrow();
});

test("a new upload cannot be cleared by an earlier confirmation", async () => {
  const { b, upload, client } = await interrupted();
  await b.checkSubmission();
  await upload();
  await b.discard();
  expect((await client.ping()).locked).toBe(true);
  expect(b.error?.code).toBe("draft-submitting");
});

test("discard checks the intent without sharing credentials and only abandons unclaimed uploads", async () => {
  const { b, upload, api, auth } = await interrupted();
  await upload();
  const abandoned = [];
  api.abandon = async id => abandoned.push(id);
  api.uploadStatus = async () => ({ status: "uploading", claimed: false });
  await b.checkSubmission();
  expect(b.confirmDiscard.uploadId).toBe(auth.id);
  expect(JSON.stringify(b.confirmDiscard)).not.toContain("private");
  expect(abandoned).toEqual([]);
  await b.discard();
  expect(abandoned).toEqual([auth.id]);
  expect(b.error).toBeFalsy();
});

test("claimed uploads can be checked until receipt or expiry, without needing the original browser", async () => {
  for (const final of ["ready", "expired"]) {
    const { b, upload, api, client } = await interrupted();
    await upload();
    api.uploadStatus = async () => ({ status: "uploading", claimed: true, expiresAt: "2026-10-09T13:10:00Z" });
    await b.checkSubmission();
    expect(b.confirmDiscard).toBeFalsy();
    expect((await client.ping()).locked).toBe(true);
    api.uploadStatus = async () => ({ status: final, submissionId: final === "ready" ? "receipt" : null });
    b.showReceipt = id => { b.receipt = id; };
    await b.checkSubmission();
    if (final === "ready") expect(b.receipt).toBe("receipt");
    else {
      await b.discard();
      expect(b.memory.open).toBe(true);
    }
    expect(b.error).toBeFalsy();
  }
});

test("lost takeover replies can be retried without replacing saved author input", async () => {
  for (const action of ["resume", "save"]) {
    const a = setup();
    await a.call("open", { projectId: "workspace", notes: "original" });
    const b = anotherPage(a);
    await b.start();
    a.mock.loseReply = action;
    await b.resume();
    expect(b.recoveryError?.transport).toBe(true);
    await b.ping();
    await b.resume();
    expect(b.memory.notes).toBe("original");
    await b.freeze();
    await b.close();
  }
});

test("claim during confirmation and an ambiguous abandon both keep the frozen draft", async () => {
  const { b, upload, api, client } = await interrupted();
  await upload();
  let claimed = false;
  api.uploadStatus = async () => ({ status: "uploading", claimed, expiresAt: "2026-10-09T13:10:00Z" });
  let calls = 0;
  api.abandon = async () => { calls++; throw { transport: true }; };
  await b.checkSubmission();
  claimed = true;
  await b.discard();
  expect(calls).toBe(0);
  expect(b.uploadExpiry).toBeTruthy();
  expect((await client.ping()).locked).toBe(true);
  claimed = false;
  await b.checkSubmission();
  await b.discard();
  expect(calls).toBe(1);
  expect(b.recoveryError?.transport).toBe(true);
  expect((await client.ping()).locked).toBe(true);
});

test("discard cannot cross a workspace binding or an upload permission denial", async () => {
  const { b, upload, api, client, host } = await interrupted();
  await upload();
  const input = { sessionId: "s", page: crypto.randomUUID(), binding: "c".repeat(64) };
  for (const action of ["frozen", "discard"]) {
    expect(() => host.browser({ ...input, action })).toThrow("workspace-denied");
  }
  api.uploadStatus = async () => { throw { status: 403 }; };
  await b.checkSubmission();
  expect(b.error?.status).toBe(403);
  expect((await client.ping()).locked).toBe(true);
});
