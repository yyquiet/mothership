import { expect, test } from "bun:test";
import { prepareSubmission, restoreSubmission } from "../image/plugins/submission-prepare.mjs";
const bundle = {
  packageName: "test",
  packageVersion: "1.2.0",
  name: "manifest",
  sha256: "a".repeat(64),
  components: { complete: true, items: [{ id: "x", name: "X" }] },
};
const source = { projectId: "workspace/test", notes: "New changes" };
async function prepare({
  args = source,
  memory = {},
  highest = null,
  previous,
  records = [],
  remote = async () => bundle,
  action = "open",
} = {}) {
  const api = {
    target: async () => ({
      resourceId: highest ? "plugin" : null,
      highest,
      current: previous && { definition: previous, name: "Custom name" },
    }),
  };
  return prepareSubmission(memory, { action, args }, { api, remote, records, signal: new AbortController().signal });
}
test("use actual release, preserve custom name, never bump or resubmit identical bytes", async () => {
  for (const [highest, previous, status] of [
    ["1.2.0", bundle, "unchanged"],
    ["1.3.0", bundle, "version-required"],
    ["1.2.0", { ...bundle, sha256: "b" }, "version-required"],
    ["1.2.0", undefined, "version-required"],
    ["1.1.0", { ...bundle, packageVersion: "1.1.0", sha256: "b" }, "ready"],
  ]) {
    const reply = await prepare({ highest, previous });
    expect(reply.status).toBe(status);
    expect(reply.memory.chosen.packageVersion).toBe("1.2.0");
    if (previous) expect(reply.memory.name).toBe("Custom name");
  }
  expect((await prepare({ records: [{ id: "id", packageName: "test", status: "pending" }] })).status).toBe("pending");
});
test("respect cleared fields, avoid repack for explicit notes edit, reject replacement of active source", async () => {
  const first = await prepare();
  expect(first.memory.step).toBe(3);
  const memory = { ...first.memory, manual: ["notes"], notes: "" };
  const remote = () => {
    throw Error("unexpected repack");
  };
  const rewrite = (args) => prepare({ memory, args, action: "update", remote });
  expect((await rewrite({ notes: "auto" })).memory.notes).toBe("");
  expect((await rewrite({ notes: "new", replaceField: "notes" })).memory.notes).toBe("new");
  expect((await rewrite({ projectId: "workspace/other" })).memory.existing).toBe(source.projectId);
});
test("combine only selected entries, require explicit version, and report source errors", async () => {
  const args = { sources: [{ projectId: source.projectId, entryIds: ["x"] }], packageName: "test", notes: "new" };
  expect((await prepare({ args })).status).toBe("needs-input");
  const result = await prepare({ args: { ...args, packageVersion: "1.2.0" } });
  expect(result.memory.selection[source.projectId]).toEqual(["x"]);
  expect(result.status).toBe("ready");
  const blocked = await prepare({
    remote: async () => {
      throw { code: "unknown-project" };
    },
  });
  expect(blocked.status).toBe("blocked");
  expect(blocked.memory.issues[0].projectId).toBe(source.projectId);
});

test("a changed manifest cannot reuse another package's name and notes on first submission", async () => {
  const { memory } = await prepare();
  const result = await prepare({
    memory,
    args: {},
    action: "check",
    remote: async () => ({ ...bundle, packageName: "different" }),
  });
  expect(result.status).toBe("blocked");
  expect(result.memory.step).toBe(2);
  expect(result.memory.chosen).toBeNull();
  expect(result.memory.failure).toBe("package-target-mismatch");
});

test("agent rechecks keep the author's notes but only retain a summary for the same artifact", async () => {
  const { memory } = await prepare({ args: { ...source, changes: "Summary of the original bundle" } });
  const recheck = (remote) => prepare({ memory, action: "check", args: {}, remote });
  expect((await recheck()).memory.changes).toBe(memory.changes);
  const changed = await recheck(async () => ({ ...bundle, sha256: "b".repeat(64) }));
  expect(changed.memory.notes).toBe(source.notes);
  expect(changed.memory.changes).toBeUndefined();
  const failed = await recheck(async () => { throw { code: "unknown-project" }; });
  expect(failed.memory.changes).toBeUndefined();
  expect(failed.memory.notes).toBe(source.notes);
});

test("restore keeps the selected components and only recomposes a previously reviewed bundle", async () => {
  const fields = {
    mode: "compose", name: "Weekly", notes: "notes", targetPackage: "", packageName: "test",
    packageVersion: "1.2.0", sources: [{ projectId: source.projectId, entryIds: ["x"] }],
  };
  const operations = [];
  const context = {
    remote: async (method, args) => {
      operations.push(method);
      if (method === "compose") expect(args.composition.sources).toEqual(fields.sources);
      return method === "provenance" ? [] : bundle;
    },
    api: { target: async () => ({ resourceId: null }) },
    signal: new AbortController().signal,
    records: [],
  };
  for (const step of [1, 2, 3]) {
    const m = await restoreSubmission({ ...fields, step }, context);
    expect(m.step).toBe(step);
    expect(m.selection[source.projectId]).toEqual(["x"]);
    expect(m.target.new).toBe(true);
    expect(operations.splice(0)).toEqual([[], ["source"], ["source", "compose", "provenance"]][step-1]);
  }
});
