import { expect, test } from "bun:test";
import { buildSync } from "esbuild";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(new URL("../../../app/package.json", import.meta.url));
const id = crypto.randomUUID();
const tag = "a".repeat(64);
const tail = "conversation.chat.turnTail";
const dock = "conversation.input.dock";

function setup({ storage = new Map(), binding = tag, entries = [], denied = false, temporary = false, fresh = false } = {}) {
  const output = buildSync({
    entryPoints: [fileURLToPath(new URL("../image/plugins/submission-chat.mjs", import.meta.url))],
    bundle: true,
    format: "cjs",
    platform: "node",
    external: ["react"],
    write: false,
  });
  const module = { exports: {} };
  new Function("require", "module", "exports", "localStorage", output.outputFiles[0].text)(require, module, module.exports, {
    getItem: (key) => storage.get(key),
    setItem: (key, value) => storage.set(key, value),
  });
  const slots = new Map(),
    prompts = [],
    reads = [];
  const ctx = {
    slots: {
      inject: (_, mount) => mount(),
      register: (options) => slots.set(options.name, options),
    },
    connection: { generation: { getSnapshot: () => ({ id: "generation" }) } },
    sessions: {
      binding: (sessionId) =>
        sessionId === "a"
          ? {
              eventSource: { getSnapshot: () => ({ entries }) },
              session: {
                beginSubmission: () => ({ requestId: "rpc", abandon() {} }),
                prompt: async (...args) => {
                  prompts.push(args);
                  return { ok: !denied };
                },
              },
            }
          : undefined,
    },
  };
  const opened = [];
  const chat = module.exports.registerSubmissionChat(ctx, {
    currentBinding: () => {
      if (fresh) throw { status: 401 };
      return binding;
    },
    authorTargets: async () => {
      fresh = false;
    },
    submission: async (key) => {
      reads.push(key);
      if (denied) throw { status: 403 };
      if (temporary) throw { status: 503 };
      return { id: key, status: "published", name: "name-secret", packageVersion: "1.2.3", submittedAt: "2026-12-22T12:14:08Z", notes: "private" };
    },
  }, (sessionId, receipt) => opened.push([sessionId, receipt]));
  const load = (sessionId, turn) =>
    slots
      .get(turn == null ? dock : tail)
      .inject(sessionId)
      .loadReceipts(turn);
  return { chat, prompts, storage, load, reads, slots, opened };
}

test("records one receipt on the original turn, restoring details only for the same binding and session", async () => {
  const entries = [{ event: { type: "turn/end", data: { turn: 3 } } }];
  const { chat, prompts, storage } = setup({ entries });
  chat.record("a", id);
  entries.push({ event: { type: "turn/end", data: { turn: 4 } } });
  chat.record("a", id);
  expect(prompts).toHaveLength(0);
  const { load, reads } = setup({ storage });
  expect(await load("b", 3)).toEqual([]);
  expect(await load("a", 4)).toEqual([]);
  expect((await load("a", 3)).map((row) => row.id)).toEqual([id]);
  expect(reads).toEqual([id]);
  expect(JSON.stringify([...storage])).not.toContain("name-secret");
  const other = setup({ storage, binding: "b".repeat(64) });
  expect(await other.load("a", 3)).toEqual([]);
  expect(other.reads).toHaveLength(0);
  expect(await setup({ storage, denied: true }).load("a", 3)).toEqual([]);
});

test("blank sessions use the native composer dock without prompting", async () => {
  const { chat, load, prompts } = setup();
  chat.record("a", id);
  expect((await load("a")).map((row) => row.id)).toEqual([id]);
  expect(prompts).toHaveLength(0);
});

test("a fresh tab verifies scope before looking up the receipt and keeps a confirmed ID on temporary failure", async () => {
  const { chat, storage } = setup();
  chat.record("a", id);
  const restored = setup({ storage, fresh: true, temporary: true });
  expect(await restored.load("a")).toEqual([{ id }]);
  const other = setup({ storage, fresh: true, binding: "b".repeat(64) });
  expect(await other.load("a")).toEqual([]);
  expect(other.reads).toHaveLength(0);
});

test("expired bindings do not let a notification failure undo a confirmed submission", () => {
  const { chat, storage } = setup({ fresh: true });
  expect(() => chat.record("a", id)).not.toThrow();
  expect(storage.size).toBe(0);
});

test("repair queues a plan request only in the named session and rejects failed admission", async () => {
  const { chat, prompts } = setup();
  await chat.repair("a", "diagnosis");
  expect(prompts).toEqual([[[{ type: "text", text: expect.stringContaining("diagnosis") }], "queue", undefined, "rpc"]]);
  expect(prompts[0][0][0].text).toContain("方案");
  await expect(chat.repair("missing", "diagnosis")).rejects.toBeDefined();
  await expect(setup({ denied: true }).chat.repair("a", "diagnosis")).rejects.toBeDefined();
  expect(prompts).toHaveLength(1);
});

test("two already-open tabs preserve each other's receipt references", async () => {
  const first = setup();
  const second = setup({ storage: first.storage });
  expect(await second.load("a")).toEqual([]);
  const otherId = crypto.randomUUID();
  first.chat.record("a", id);
  second.chat.record("a", otherId);
  const reopened = setup({ storage: first.storage });
  expect((await reopened.load("a")).map((row) => row.id)).toEqual([id, otherId]);
});

test("receipt clicks use the originating session without sending a prompt or persisting private details", async () => {
  const { chat, storage, slots, opened, prompts } = setup();
  chat.record("a", id);
  const { loadReceipts, open } = slots.get(dock).inject("a");
  const [row] = await loadReceipts();
  expect(row.submittedAt).toBe("2026-12-22T12:14:08Z");
  expect(row.notes).toBeUndefined();
  open(row.id);
  expect(opened).toEqual([["a", id]]);
  expect(prompts).toHaveLength(0);
  expect(JSON.stringify([...storage])).not.toContain(row.submittedAt);
});
