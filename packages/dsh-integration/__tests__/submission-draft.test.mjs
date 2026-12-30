import { expect, test } from "bun:test";

async function setup() {
  const { submissionDrafts } = await import("../image/plugins/submission-draft.mjs").catch(() => ({}));
  expect(typeof submissionDrafts).toBe("function");
  const active = new Set(["one", "two"]);
  const host = submissionDrafts((id) => active.has(id));
  const input = { sessionId: "one", page: crypto.randomUUID(), binding: "a".repeat(64) };
  const send = (action, data = {}) => host.browser({ ...input, action, ...data });
  const tool = (action, args = {}, signal = new AbortController().signal) => host.run("one", "call", action, args, signal);
  return { active, send, tool, host, input };
}
test("draft belongs to a live session and its browser, rejects stale edits and duplicate freezes", async () => {
  const { send, active, host, input } = await setup();
  const draft = send("open");
  expect(send("open")).toEqual(draft);
  expect(() => send("open", { page: crypto.randomUUID() })).toThrow();
  expect(() => send("save", { ...draft, binding: "b".repeat(64) })).toThrow();
  expect(() => send("close", { ...draft, sessionId: "two" })).toThrow();
  const preview = { packageName: "foo", packageVersion: "1.0.0", sha256: "e".repeat(64) };
  const saved = send("save", {
    ...draft,
    fields: { ...preview, step: 3, projectId: "workspace", name: "human", token: "secret", notes: "notes" },
  });
  await host.browser(
    { ...input, action: "inspect", operation: "preview", projectId: "workspace", ...saved },
    { preview: async () => preview },
    new AbortController().signal,
  );
  expect(saved.revision).toBeGreaterThan(draft.revision);
  expect(() => send("save", draft)).toThrow();
  expect(() => send("freeze", draft)).toThrow();
  const frozen = send("freeze", saved);
  expect(() => send("freeze", frozen)).toThrow();
  expect(() => send("save", frozen)).toThrow();
  const unlocked = send("release", frozen);
  await expect(
    host.browser(
      { ...input, action: "inspect", operation: "preview", projectId: "workspace", ...unlocked },
      {
        preview: async () => {
          throw Error("missing-entry");
        },
      },
      new AbortController().signal,
    ),
  ).rejects.toThrow("missing-entry");
  expect(() => send("freeze", unlocked)).toThrow();
  send("close", unlocked);
  expect(send("open").id).not.toBe(draft.id);
  active.delete("one");
  expect(() => send("open")).toThrow();
});
test("tool calls require current revision and browser acknowledgement, never expose raw credentials or submit", async () => {
  const { send, tool } = await setup();
  const pending = tool("open");
  const req = send("take", { callId: "call" });
  expect(req.action).toBe("open");
  const draft = send("open");
  send("finish", {
    ...draft,
    callId: "call",
    fields: { name: "author", notes: "notes", auth: { token: "secret" } },
    result: { status: "ready", token: "secret" },
  });
  const reply = await pending;
  expect(reply.name).toBe("author");
  expect(JSON.stringify(reply)).not.toContain("secret");
  expect((await tool("update", draft)).status).toBe("stale");
  expect((await tool("submit", reply)).status).toBe("unavailable");
  const delayed = tool("check", reply);
  send("take", { callId: "call" });
  send("close", reply);
  expect((await delayed).status).toBe("closed");
  expect(() => send("finish", { ...reply, callId: "call" })).toThrow();
});
test("only four preparation tools, with the execution session and no model-supplied owner", async () => {
  const { registerSubmissionTools } = await import("../image/plugin-check.mjs");
  expect(typeof registerSubmissionTools).toBe("function");
  const tools = [];
  const values = [];
  registerSubmissionTools(
    {
      tools: {
        register(t) {
          tools.push(t);
        },
      },
      get: () => ({ run: (...args) => values.push(args) }),
    },
    (t) => t,
  );
  expect(tools.map((t) => t.name)).toEqual(["open", "get", "update", "check"].map((x) => "mothership_submission_" + x));
  await tools[0].execute(
    { sessionId: "other" },
    { agent: { session: { id: "standard" } }, callId: "actual", signal: new AbortController().signal },
  );
  expect(values[0].slice(0, 3)).toEqual(["standard", "actual", "open"]);
});
test("submission tools bind the native session folder and expose only picker references to the browser", async () => {
  const { registerSubmissionTools } = await import("../image/plugin-check.mjs");
  const { host, input, send } = await setup();
  const tools = {};
  registerSubmissionTools({ tools: { register: tool => { tools[tool.name] = tool; } }, get: () => host }, tool => tool);
  const cwd = "/data/home/my-plugins";
  const exec = { agent: { session: { id: "one", header: { cwd } } }, callId: "call", signal: new AbortController().signal };
  const pack = {
    projectPath(path, base) {
      expect(base).toBe(cwd);
      expect(["demo", "./demo", cwd + "/demo"]).toContain(path);
      return "directory/demo";
    },
    sessionProject(id, base) {
      expect(base).toBe(cwd);
      expect(id).toBe("workspace/demo");
      return "directory/demo";
    },
  };
  for (const selection of [
    { path: "./demo" }, { path: cwd + "/demo" }, { projectId: "workspace/demo" },
    { sources: [{ path: "demo", entryIds: ["one"] }] },
    { sources: [{ projectId: "workspace/demo", entryIds: ["one"] }] },
  ]) {
    const request = tools.mothership_submission_open.execute({ ...selection, cwd: "/other" }, exec);
    const { args } = host.browser({ ...input, action: "take", callId: "call" }, pack);
    expect(args.projectId ?? args.sources[0].projectId).toBe("directory/demo");
    expect(JSON.stringify(args)).not.toContain(cwd);
    expect(JSON.stringify(args)).not.toContain('"path"');
    send("reject", { callId: "call", code: "unknown-project" });
    expect((await request).status).toBe("blocked");
  }
  const open = tools.mothership_submission_open;
  expect(await open.execute({ path: "demo", projectId: "workspace/demo" }, exec)).toEqual({ status: "invalid" });
  const duplicate = open.execute({ sources: ["demo", "./demo"].map(path => ({ path, entryIds: ["one"] })) }, exec);
  expect(host.browser({ ...input, action: "take", callId: "call" }, pack)).toBeNull();
  expect((await duplicate).status).toBe("invalid");
});

test("a target query does not borrow the active draft's artifact and an unverified check cannot freeze", async () => {
  const { send, tool } = await setup();
  const draft = send("save", {
    ...send("open"),
    fields: { name: "A", notes: "A", packageName: "a", packageVersion: "1.0.0", sha256: "a".repeat(64), step: 3 },
  });
  const result = tool("get", { packageName: "b" });
  send("take", { callId: "call" });
  send("finish", { callId: "call", fields: { packageName: "b" } });
  expect((await result).sha256).toBeUndefined();
  expect(() => send("freeze", draft)).toThrow();
});

test("taking over a session preserves public fields and fences old writes, previews and close", async () => {
  const { send, host, input } = await setup();
  const other = { page: crypto.randomUUID() };
  const first = send("open");
  const draft = send("save", { ...first, fields: { name: "draft", notes: "saved", token: "private", auth: { secret: "private" } } });
  let finish;
  const preview = host.browser({ ...input, ...draft, action: "inspect", operation: "preview", projectId: "foo" },
    { preview: () => new Promise(resolve => { finish = resolve; }) }, new AbortController().signal);
  expect(() => send("open", other)).toThrow("draft-in-use");
  expect(() => send("resume", { ...other, binding: "b".repeat(64) })).toThrow("workspace-denied");
  const next = send("resume", other);
  expect(next).toEqual({ ...draft, revision: draft.revision + 1, fields: { name: "draft", notes: "saved" } });
  expect(send("resume", other)).toEqual(next);
  finish({ sha256: "e".repeat(64) });
  await expect(preview).rejects.toThrow("stale-operation");
  for (const action of ["save", "freeze", "close", "ping"])
    expect(() => send(action, draft)).toThrow("draft-in-use");
  expect(send("ping", { ...other, ...next }).revision).toBe(next.revision);
});

test("an active tool or frozen submission cannot be displaced", async () => {
  const { send, tool, host, input } = await setup();
  const other = { page: crypto.randomUUID() };
  const initial = send("open");
  const reading = tool("get");
  expect(() => send("resume", other)).toThrow("busy");
  send("take", { callId: "call" });
  send("finish", { callId: "call" });
  await reading;
  const preview = { packageName: "foo", packageVersion: "1.0.0", sha256: "e".repeat(64) };
  const draft = send("save", { ...initial, fields: { ...preview, step: 3, projectId: "one", name: "A", notes: "B" } });
  await host.browser({ ...input, ...draft, action: "inspect", operation: "preview", projectId: "one" },
    { preview: async () => preview }, new AbortController().signal);
  const frozen = send("freeze", draft);
  expect(() => send("resume", other)).toThrow("draft-submitting");
  send("release", frozen);
  const resumed = send("resume", other);
  expect(() => send("freeze", { ...other, ...resumed })).toThrow("stale-operation");
});
