import { comparePluginVersions } from "@mothership/plugins/version";
import { publicCompositionIssues } from "@mothership/plugins/diagnostics";
import { pluginReason } from "./failures.mjs";

const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const text = (s, n) => typeof s === "string" && s.length <= n;
function fail(code = "invalid-request") {
  throw Object.assign(Error(code), { code });
}
function version(row) {
  return { id: row.id, revision: row.revision };
}

// An author RPC may also carry an upload token. Never project the whole request into the conversation.
function project(fields) {
  const out = {};
  for (const key of [
    "name",
    "notes",
    "packageName",
    "packageVersion",
    "projectId",
    "targetPackage",
    "highest",
    "sha256",
    "mode",
    "changes",
    "notice",
  ]) {
    if (text(fields?.[key], key === "notes" ? 4000 : 1024)) out[key] = fields[key];
  }
  if ([1, 2, 3].includes(fields?.step)) out.step = fields.step;
  if (uuid.test(fields?.pendingId)) out.pendingId = fields.pendingId;
  if (Array.isArray(fields?.issues)) out.issues = publicCompositionIssues(fields.issues).slice(0, 10);
  for (const key of ["components", "removed", "manual"]) {
    if (Array.isArray(fields?.[key])) out[key] = fields[key].filter((s) => text(s, 300)).slice(0, 128);
  }
  if (Array.isArray(fields?.sources))
    out.sources = fields.sources.slice(0, 32).map((row) => ({
      projectId: text(row?.projectId, 300) ? row.projectId : "",
      entryIds: Array.isArray(row?.entryIds) ? row.entryIds.filter((v) => text(v, 300)).slice(0, 5000) : [],
    }));
  return out;
}

/** One author and page per live session. Only an executing tool can issue an edit request.
 * A live tool/call (never transcript replay) wakes the browser, which resolves browser-only metadata. */
export function submissionDrafts(isLiveSession) {
  const drafts = new Map(),
    pending = new Map();
  const stale = () => fail("stale-operation");
  function close(sessionId) {
    drafts.delete(sessionId);
    pending.get(sessionId)?.end({ status: "closed" });
  }
  function sweep(now = Date.now()) {
    for (const [sid, row] of drafts) if (row.expires <= now || !isLiveSession(sid)) close(sid);
  }
  function run(sessionId, callId, action, args, signal, authorize, cwd) {
    if (!isLiveSession(sessionId) || !text(callId, 300) || !["open", "get", "update", "check"].includes(action))
      return { status: "unavailable" };
    const row = drafts.get(sessionId);
    if (row?.locked || pending.has(sessionId)) return { status: "busy" };
    if (["update", "check"].includes(action) && (!row || row.id !== args.id || row.revision !== args.revision))
      return { status: "stale" };
    if (signal.aborted) return { status: "cancelled" };
    return new Promise((resolve) => {
      const abort = () => end({ status: "cancelled" });
      let timer = setTimeout(() => end({ status: "browser-unavailable" }), 9000);
      function extend() {
        clearTimeout(timer);
        timer = setTimeout(() => end({ status: "cancelled" }), 115000);
      }
      function end(result) {
        if (pending.get(sessionId)?.end !== end) return;
        clearTimeout(timer);
        signal.removeEventListener("abort", abort);
        pending.delete(sessionId);
        resolve(result);
      }
      signal.addEventListener("abort", abort, { once: true });
      pending.set(sessionId, { callId, action, args, base: row && version(row), end, extend, authorize, signal, cwd });
    });
  }
  function browser(input, pack, signal) {
    const { sessionId, page, binding, action, id, revision, callId } = input;
    if (!text(sessionId, 200) || !sessionId || !uuid.test(page) || !/^[\da-f]{64}$/i.test(binding) || !isLiveSession(sessionId))
      fail("workspace-denied");
    const row = drafts.get(sessionId),
      request = pending.get(sessionId);
    if (row && row.binding !== binding) fail("workspace-denied");
    const expires = Date.now() + 180000;
    // A second page can check the exact frozen attempt, never its upload credential.
    if (action === "frozen") {
      if (!row?.locked) return null;
      return { ...version(row), uploadId: row.uploadId };
    }
    if (action === "discard") {
      // An upload may have started while the confirmation dialog was open.
      if (!row?.locked || row.id !== id || row.revision !== revision || row.uploadId !== input.uploadId) stale();
      close(sessionId);
      return null;
    }
    if (row && row.page !== page && action !== "resume")
      fail(row.locked ? "draft-submitting" : "draft-in-use");
    if (action === "resume") {
      // Only a user action can transfer ownership. Never steal a confirmed upload or an active tool call.
      if (row?.locked) fail("draft-submitting");
      if (request) fail("busy");
      if (row) {
        if (row.page !== page) {
          // Replace the row so even a late inspection from the old page cannot authorize submission.
          drafts.set(sessionId, { id: row.id, revision: row.revision + 1, page, binding, expires, fields: row.fields });
        }
        return { ...version(drafts.get(sessionId)), fields: row.fields };
      }
    }
    if (action === "take") {
      if (!request || request.callId !== callId || request.page) return null;
      if (request.base && (row?.id !== request.base.id || row.revision !== request.base.revision)) {
        request.end({ status: "stale" });
        return null;
      }
      const args = { ...request.args };
      try {
        const resolve = ({ path, projectId }) => {
          if (path !== undefined) return pack.projectPath(path, request.cwd);
          return request.cwd === undefined ? projectId : pack.sessionProject(projectId, request.cwd);
        };
        if (args.path !== undefined || args.projectId !== undefined) {
          args.projectId = resolve(args);
          delete args.path;
        }
        if (args.sources) {
          args.sources = args.sources.map(row => ({ projectId: resolve(row), entryIds: row.entryIds }));
          if (new Set(args.sources.map(row => row.projectId)).size !== args.sources.length) {
            request.end({ status: "invalid" });
            return null;
          }
        }
      } catch (error) {
        request.end({ status: "blocked", code: pluginReason(error.code) ?? "unknown-project" });
        return null;
      }
      request.extend();
      request.page = page;
      request.binding = binding;
      return { action: request.action, args, ...request.base };
    }
    if (action === "open" || action === "resume") {
      if (!row) {
        if (drafts.size >= 100) fail("busy");
        drafts.set(sessionId, { id: crypto.randomUUID(), revision: 0, page, binding, expires, fields: {} });
      }
      return version(drafts.get(sessionId));
    }
    if (action === "reject" || action === "finish") {
      if (!request || request.callId !== callId || request.page !== page || request.binding !== binding) stale();
      if (action === "reject") {
        request.end({ status: "blocked", code: pluginReason(input.code) ?? "operation-failed" });
        return null;
      }
      if (request.action === "get") {
        request.end(
          request.args.packageName
            ? { status: "verified", ...project(input.fields) }
            : { status: row ? "ready" : "empty", ...row?.fields, ...(row && version(row)) },
        );
        return row ? version(row) : null;
      }
    }
    if (!row || id !== row.id) stale();
    row.expires = expires;
    if (action === "ping") return { ...version(row), locked: !!row.locked };
    if (action === "close") {
      close(sessionId);
      return null;
    }
    if (revision !== row.revision) stale();
    if (action === "inspect") {
      const { operation, projectId, composition } = input;
      if (row.locked || !["source", "preview", "compose"].includes(operation)) fail("busy");
      if (
        callId &&
        (!request || request.callId !== callId || request.page !== page || request.binding !== binding || !request.authorize)
      )
        stale();
      // A failed recheck must invalidate the last accepted bytes, even at the same revision.
      const inspection = Symbol();
      if (operation !== "source") {
        row.checked = undefined;
        row.inspection = inspection;
      }
      const lifetime = callId ? AbortSignal.any([signal, request.signal]) : signal;
      return pack[operation](
        operation === "compose" ? composition : projectId,
        lifetime,
        callId ? request.authorize : undefined,
      ).then((value) => {
        lifetime.throwIfAborted();
        if (drafts.get(sessionId) !== row || row.revision !== revision || !isLiveSession(sessionId)) stale();
        if (operation !== "source" && row.inspection !== inspection) stale();
        if (operation !== "source")
          row.checked = {
            sha256: value.sha256,
            packageName: value.packageName,
            packageVersion: value.packageVersion,
            projectId: operation === "preview" ? projectId : undefined,
            sources: composition?.sources ?? [],
          };
        return value;
      });
    }
    if (action === "attach" && row.locked) {
      if (!uuid.test(input.uploadId) || (row.uploadId && row.uploadId !== input.uploadId)) stale();
      row.uploadId = input.uploadId;
      return version(row);
    }
    if (action === "release" && row.locked) {
      row.locked = false;
      delete row.uploadId;
      return version(row);
    }
    if (row.locked) fail("busy");
    if (action === "freeze") {
      if (pending.has(sessionId)) fail("busy");
      const f = row.fields,
        c = row.checked;
      if (
        !c ||
        !f.sha256 ||
        f.step !== 3 ||
        f.pendingId ||
        !f.name?.trim() ||
        !f.notes?.trim() ||
        f.issues?.length ||
        (f.highest && comparePluginVersions(f.packageVersion, f.highest) <= 0) ||
        ["packageName", "packageVersion", "sha256", "projectId"].some((key) => f[key] !== c[key]) ||
        JSON.stringify(f.sources ?? []) !== JSON.stringify(c.sources)
      )
        stale();
      row.locked = true;
    } else if (action === "save" || action === "finish") {
      if (action === "finish" && request.base?.revision !== undefined && row.revision !== request.base.revision) stale();
      row.fields = project(input.fields);
    } else fail();
    row.revision++;
    if (action === "finish") {
      const status = ["ready", "blocked", "unchanged", "version-required", "pending", "needs-input", "prepared"].includes(
        input.result?.status,
      )
        ? input.result.status
        : "blocked";
      request.end({ status, ...version(row), ...row.fields });
    }
    return version(row);
  }
  return {
    browser,
    run,
    close,
    sweep,
    dispose() {
      for (const id of new Set([...drafts.keys(), ...pending.keys()])) close(id);
    },
  };
}
