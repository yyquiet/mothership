import { createElement as h, useEffect, useState, useSyncExternalStore } from "react";
import { displayLocale, msg, subscribeLocale } from "../locale.mjs";

const tail = "conversation.chat.turnTail";
const dock = "conversation.input.dock";
const statusKeys = { pending: "pendingReview", published: "published", rejected: "rejected", withdrawn: "withdrawn" };
const validId = (id) => typeof id === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id);

function readIndex(key) {
  try {
    const data = JSON.parse(localStorage.getItem(key) ?? "[]");
    return data.filter(
      (item) => validId(item?.id) && typeof item.binding === "string" && (item.turn === null || Number.isSafeInteger(item.turn)),
    );
  } catch {
    return [];
  }
}

function Receipts({ turn, sessionId, loadReceipts, revision, generation }) {
  const number = turn?.turn;
  const current = useSyncExternalStore(generation.subscribe, generation.getSnapshot)?.id;
  const change = useSyncExternalStore(revision.subscribe, revision.getSnapshot);
  useSyncExternalStore(subscribeLocale, displayLocale);
  const [attempt, retry] = useState(0);
  const [result, setResult] = useState();
  useEffect(() => {
    if (current == null) return;
    const controller = new AbortController();
    loadReceipts(number, controller.signal).then((rows) => {
      if (controller.signal.aborted) return;
      setResult(rows.length ? { rows, current, number, sessionId } : undefined);
    });
    return () => controller.abort();
  }, [loadReceipts, number, sessionId, current, change, attempt]);
  if (current == null || result?.current !== current || result.number !== number || result.sessionId !== sessionId) return null;
  return h(
    "div",
    { role: "status", style: { overflowWrap: "anywhere" } },
    result.rows.map((row) =>
      h(
        "p",
        { key: row.id },
        msg("submissionChatReceipt", { id: row.id }),
        " · ",
        row.status
          ? [row.name, row.packageVersion, msg(statusKeys[row.status])].join(" · ")
          : h("button", { type: "button", onClick: () => retry((n) => n + 1) }, msg("retry")),
      ),
    ),
  );
}

/** Client-only receipt references. DSH's durable message events also enter the model context. */
export function registerSubmissionChat(ctx, api) {
  const sessions = new Map();
  const generation = {
    subscribe: (listener) => ctx.connection.generation.subscribe(listener),
    getSnapshot: () => ctx.connection.generation.getSnapshot(),
  };
  function index(sessionId) {
    if (sessions.has(sessionId)) return sessions.get(sessionId);
    const key = "mothership.plugin.receipts." + sessionId;
    let entries = readIndex(key);
    const listeners = new Set();
    const revision = {
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      getSnapshot: () => entries,
    };
    async function loadReceipts(turn, signal) {
      const matches = entries.filter((entry) => entry.turn === (turn ?? null));
      if (!matches.length) return [];
      let binding;
      try {
        binding = api.currentBinding();
      } catch {
        // On a fresh page no market request may have pinned the browser scope yet.
        try {
          await api.authorTargets(signal);
          binding = api.currentBinding();
        } catch {
          return [];
        }
      }
      const ids = new Set(matches.filter((item) => item.binding === binding).map((item) => item.id));
      const rows = await Promise.all(
        [...ids].map(async (id) => {
          try {
            const row = await api.submission(id, signal);
            return { id, name: row.name, packageVersion: row.packageVersion, status: row.status };
          } catch (error) {
            if (signal?.aborted || [401, 403, 404, 410].includes(error?.status)) return null;
            return { id };
          }
        }),
      );
      return rows.filter(Boolean);
    }
    const state = {
      inject: { loadReceipts, revision, generation },
      add(binding, id, turn) {
        if (entries.some((item) => item.binding === binding && item.id === id)) return;
        // Another tab may have recorded a receipt since this Session was mounted.
        const merged = new Map();
        for (const item of [...readIndex(key), ...entries, { binding, id, turn }]) {
          const identity = item.binding + "/" + item.id;
          if (!merged.has(identity)) merged.set(identity, item);
        }
        entries = [...merged.values()];
        try {
          localStorage.setItem(key, JSON.stringify(entries));
        } catch {
          /* Private browsing or quota exhaustion still allows this page's receipt. */
        }
        for (const notify of listeners) notify();
      },
    };
    sessions.set(sessionId, state);
    return state;
  }
  for (const name of [tail, dock]) {
    ctx.slots.inject(name, () =>
      ctx.slots.register(
        {
          name,
          id: "@mothership/dsh-plugins/submission",
          inject: (sessionId) => index(sessionId).inject,
        },
        Receipts,
      ),
    );
  }
  return {
    record(sessionId, submissionId) {
      if (!sessionId || !validId(submissionId)) return;
      try {
        const entries = ctx.sessions.binding(sessionId)?.eventSource.getSnapshot().entries;
        const last = entries?.findLast((entry) => entry.event.type === "turn/end");
        index(sessionId).add(api.currentBinding(), submissionId, last?.event.data.turn ?? null);
      } catch {
        // A closed Session or expired binding cannot reverse the platform's accepted submission.
      }
    },
    async repair(sessionId, diagnosisText) {
      const session = ctx.sessions.binding(sessionId)?.session;
      if (!session || !diagnosisText?.trim()) throw { code: "invalid-request" };
      const text = msg("submissionRepairPlan") + "\n\n" + diagnosisText;
      const submission = session.beginSubmission({ mode: "queue", text, attachments: [] });
      try {
        const result = await session.prompt([{ type: "text", text }], "queue", undefined, submission.requestId);
        if (result.ok) return;
      } catch {
        submission.abandon();
      }
      throw { code: "operation-failed" };
    },
  };
}
