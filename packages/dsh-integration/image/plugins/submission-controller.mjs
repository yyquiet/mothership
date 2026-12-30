import { prepareSubmission, restoreSubmission, draftFields } from "./submission-prepare.mjs";

const manualFields = ["name", "notes", "mode", "projectId", "sources", "packageName", "packageVersion"];
const stale = () => {
  throw { code: "stale-operation" };
};
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const conflict = (error) => ["draft-in-use", "draft-submitting"].includes(error?.code);

/** The browser serializes writes, but advances the edit counter immediately, even during an async preview. */
export function submissionController({ sessionId, page, api, remote, notify, reveal, previousClose }) {
  const lifetime = new AbortController();
  const signal = lifetime.signal;
  let revision,
    closing,
    uncertain,
    edits = 0,
    saved,
    queue = Promise.resolve(),
    locked = false;
  const send = async (action, data = {}) => {
    await previousClose;
    signal.throwIfAborted();
    return remote("draft", { sessionId, page, action, ...data }, signal);
  };
  const enqueue = (fn, report = true) => {
    const task = queue.then(fn);
    queue = task.catch((error) => {
      if (report && !signal.aborted && error !== client.error) client.fail(error);
    });
    return task;
  };
  // Only one write may be awaiting acknowledgement for this page. Never replay a tool or an upload.
  async function write(action, data, accepted) {
    if (uncertain) throw { transport: true };
    try {
      revision = await send(action, { ...revision, ...data });
    } catch (error) {
      if (conflict(error)) client.fail(error);
      if (error?.transport && !signal.aborted) {
        uncertain = { action, accepted };
        client.fail(error);
      }
      throw error;
    }
    accepted?.();
  }
  async function open() {
    if (revision) return;
    const result = await send("open");
    if (signal.aborted) return;
    revision = result;
  }
  const client = {
    memory: {},
    records: [],
    generation: 0,
    fail(error) {
      client.error = error;
      if (conflict(error)) {
        revision = uncertain = undefined;
        locked = false;
        client.memory = {};
      }
      if ([401, 403].includes(error?.status)) {
        client.memory = {};
        void client.close();
      }
      notify();
    },
    async start() {
      if (client.memory.open || client.loading || client.receipt || client.error || signal.aborted) return;
      client.loading = true;
      try {
        client.records = await api.submissions(signal);
        await enqueue(open);
        client.memory = { open: true };
        saved = draftFields(client.memory);
      } catch (e) {
        client.fail(e);
      } finally {
        client.loading = false;
        notify();
      }
    },
    async checkSubmission(discard = false) {
      if (client.loading || signal.aborted || client.error?.code !== "draft-submitting") return;
      client.loading = true;
      client.recoveryError = client.uploadExpiry = undefined;
      notify();
      try {
        const frozen = discard ? client.confirmDiscard : await send("frozen");
        if (discard && !frozen) return;
        const id = frozen?.uploadId;
        const state = id && (await api.uploadStatus(id, signal));
        if (state?.status === "uploading" && state.claimed) {
          client.uploadExpiry = state.expiresAt;
          return;
        }
        if (frozen && !discard && !state?.submissionId) {
          client.confirmDiscard = frozen;
          return;
        }
        // The platform serializes abandon with claim. Never clear the lock on an ambiguous response.
        if (state?.status === "uploading") await api.abandon(id, signal);
        if (frozen) await send("discard", frozen);
        client.error = null;
        if (state?.submissionId) client.showReceipt(state.submissionId);
      } catch (error) {
        if ([401, 403].includes(error?.status)) client.fail(error);
        else client.recoveryError = error;
      } finally {
        if (discard) client.confirmDiscard = undefined;
        client.loading = false;
        notify();
      }
      if (!client.error && !client.receipt) await client.start();
    },
    discard() {
      return client.checkSubmission(true);
    },
    cancelDiscard() {
      client.confirmDiscard = undefined;
      notify();
    },
    async resume() {
      if (client.loading || signal.aborted || locked || client.memory.attempt) return;
      if (client.error?.code === "draft-submitting") return client.checkSubmission();
      if (client.error?.code !== "draft-in-use") {
        // A full RPC queue only permits a retry, never a takeover.
        client.error = null;
        if (!revision) return client.start();
        notify();
        return client.ping();
      }
      client.loading = true;
      client.recoveryError = undefined;
      notify();
      try {
        const records = await api.submissions(signal);
        const { id, revision: number, fields } = await enqueue(() => send("resume"), false);
        revision = { id, revision: number };
        uncertain = undefined;
        const memory = await restoreSubmission(fields, { api, records, remote: client.remote, signal });
        const restored = draftFields(memory);
        revision = await enqueue(() => send("save", { ...revision, fields: restored }), false);
        client.records = records;
        client.memory = memory;
        saved = restored;
        client.busy = false;
        client.error = null;
        client.generation++;
      } catch (error) {
        // Even a lost reply can mean the transfer succeeded. Read the fields again on explicit retry.
        if (error?.transport || error?.code === "busy") client.recoveryError = error;
        else if (!signal.aborted) client.fail(error);
      } finally {
        client.loading = false;
        notify();
      }
    },
    changed() {
      if (!revision || signal.aborted || locked) return;
      const current = draftFields(client.memory);
      if (equal(current, saved)) return;
      const manual = new Set(client.memory.manual);
      for (const key of manualFields) if (!equal(saved?.[key], current[key])) manual.add(key);
      client.memory.manual = current.manual = [...manual];
      if (saved?.sha256 !== current.sha256) {
        delete client.memory.changes;
        delete current.changes;
      }
      saved = current;
      edits++;
      // Coalesce queued keystrokes. A keystroke immediately invalidates in-flight agent proposals.
      void enqueue(async () => {
        if (saved === current) await write("save", { fields: current });
      });
    },
    async remote(method, args, abort, callId) {
      if (method === "upload" || method === "reconcile") {
        // Register the intent before sending any bytes. A discarded page cannot start a late upload.
        // Transient errors stay in the confirmation dialog so the original attempt can be retried.
        await enqueue(() => send("attach", { ...revision, uploadId: args.auth.id }), false);
      }
      if (!["source", "preview", "compose"].includes(method)) return remote(method, args, abort);
      const inspect = () =>
        remote(
          "draft",
          { sessionId, page, action: "inspect", ...revision, operation: method, ...args, callId },
          abort ? AbortSignal.any([signal, abort]) : signal,
        );
      // A manual recheck clears old diagnostics in the same render. Serialize that save after inspection.
      // Agent inspections stay interruptible by human edits, which take precedence over their result.
      if (!callId) return enqueue(inspect, false);
      await queue;
      return inspect();
    },
    async handle(callId) {
      let taken = false;
      try {
        const start = edits;
        const records = await api.submissions(signal);
        let request;
        // DSH appends tool/call before dispatch, including the scoped file permission check.
        for (const delay of [0, 80, 180, 350, 700, 1400, 2400]) {
          if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
          signal.throwIfAborted();
          request = await send("take", { callId });
          if (request) break;
        }
        if (!request) return;
        taken = true;
        const { action, args } = request;
        if (action === "get") {
          await queue;
          let fields;
          if (args.packageName) {
            const target = await api.target(args.packageName, signal);
            fields = {
              packageName: args.packageName,
              highest: target.highest,
              sha256: target.current?.definition?.sha256,
              pendingId: records.find((r) => r.packageName === args.packageName && r.status === "pending")?.id,
            };
          }
          await send("finish", { callId, fields });
          return;
        }
        function fresh() {
          if (
            edits !== start ||
            locked ||
            client.memory.attempt ||
            client.busy ||
            client.loading ||
            client.error ||
            client.receipt ||
            signal.aborted
          )
            stale();
        }
        fresh();
        client.loading = true;
        client.records = records;
        await enqueue(open);
        signal.throwIfAborted();
        reveal();
        notify();
        const next = await prepareSubmission(client.memory, request, {
          api,
          remote: (...a) => client.remote(...a, callId),
          records,
          signal,
        });
        client.loading = false;
        await enqueue(async () => {
          fresh();
          const fields = draftFields(next.memory);
          await write("finish", { callId, fields, result: { status: next.status } }, () => {
            if (edits !== start || signal.aborted || client.busy || client.memory.attempt) return;
            saved = fields;
            client.memory = next.memory;
            client.generation++;
          });
        }, false);
      } catch (error) {
        if (taken) await send("reject", { callId, code: error.code }).catch(() => {});
        if (error?.code !== "maintainer-required" && ([401, 403].includes(error?.status) || (taken && !client.memory.open)))
          client.fail(error);
        else if (error?.code === "maintainer-required" && !client.memory.open && revision) {
          client.memory = { open: true, failure: error.code };
          saved = draftFields(client.memory);
        }
      } finally {
        if (taken) {
          client.loading = false;
          notify();
        }
      }
    },
    async freeze() {
      await enqueue(async () => {
        if (locked) return;
        if (client.error || !revision) stale();
        await write("freeze");
        locked = true;
      }, false);
    },
    async release() {
      if (locked)
        await enqueue(async () => {
          await write("release");
          locked = false;
        });
    },
    async ping() {
      if (!revision || signal.aborted || conflict(client.error)) return;
      try {
        return await enqueue(async () => {
          const current = await send("ping", revision);
          if (!client.error?.transport) return current;
          const delta = current.revision - revision.revision;
          if (current.id !== revision.id || (delta !== 0 && !(uncertain && delta === 1))) stale();
          if (current.locked && !["freeze", "release"].includes(uncertain?.action)) stale();
          if (delta) uncertain.accepted?.();
          revision = { id: current.id, revision: current.revision };
          uncertain = undefined;
          // A failed freeze never reached the upload. Return to review for a new human confirmation.
          if (current.locked) await write("release");
          locked = false;
          if (!client.memory.open) client.memory = { open: true };
          await write("save", { fields: draftFields(client.memory) });
          client.error = null;
          notify();
          return revision;
        }, false);
      } catch (e) {
        if (!signal.aborted && !e?.transport) client.fail(e);
      }
    },
    close() {
      if (!closing) {
        lifetime.abort();
        edits++;
        closing = revision
          ? remote("draft", { sessionId, page, action: "close", ...revision }, AbortSignal.timeout(5000)).catch(() => {})
          : Promise.resolve(previousClose);
      }
      return closing;
    },
  };
  return client;
}
