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
