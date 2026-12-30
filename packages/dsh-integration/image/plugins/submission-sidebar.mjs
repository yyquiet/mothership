import { createElement as h, useLayoutEffect, useState, useSyncExternalStore } from "react";
import { newRequestId } from "@mothership/api/client";
import { msg, subscribeLocale, displayLocale } from "../locale.mjs";
import { submissionController } from "./submission-controller.mjs";
import { registerSubmissionChat } from "./submission-chat.mjs";
import { Receipt } from "./views/submission-receipt.mjs";
import { Button, Dialog, Notice } from "./view.mjs";
import { pluginFeedback } from "./feedback.mjs";
import { AuthorForm } from "./views/author.mjs";

const id = "@mothership/dsh-plugins/submission",
  kind = "mothership-submission";

function DraftRecovery({ client, close }) {
  const { error, loading, uploadExpiry, recoveryError, cancelDiscard } = client;
  const editing = error.code === "draft-in-use", submitting = error.code === "draft-submitting";
  const action = editing ? "submissionTakeover" : submitting ? "submissionDiscardAttempt" : "retry";
  const hint = uploadExpiry
    ? msg("submissionUploadActive", { time: new Date(uploadExpiry).toLocaleTimeString(displayLocale()) })
    : msg("submissionCheckHint");
  return h("div", { className: "ms-plugin-market mp-draft-recovery" },
    h("div", { role: "status" }, editing || submitting
      ? h(Notice, { title: msg(editing ? "submissionDraftInUse" : "submissionDraftSubmitting") },
          h("p", null, editing ? msg("submissionTakeoverHint") : hint))
      : pluginFeedback(error, "submissionDraftExpired")),
    recoveryError && h("div", { role: "alert" }, pluginFeedback(recoveryError, "tryAgainToContinue")),
    h("div", { className: "mp-row mp-wrap" },
      (editing || submitting || error.code === "busy") &&
        h(Button, { primary: editing, disabled: loading, onClick: () => void client.resume() },
          msg(uploadExpiry ? "checkPreviousSubmission" : action)),
      h(Button, { disabled: loading, onClick: close }, msg("close"))),
    client.confirmDiscard && h(Dialog, {
      title: msg("submissionDiscardAttempt"), confirm: true, busy: loading, close: cancelDiscard,
      footer: [
        h(Button, { key: "cancel", disabled: loading, onClick: cancelDiscard }, msg("cancel")),
        h(Button, { key: "discard", disabled: loading, onClick: () => void client.discard() }, msg("submissionDiscardAttempt")),
      ],
    }, h("p", null, msg("submissionDiscardHint"))));
}

/** Keep the standard drawer and this non-modal seat on exactly the same author workflow. */
export function SubmissionPane({ client, api, locale, onSubmitted, onAbandoned }) {
  useSyncExternalStore(subscribeLocale, displayLocale);
  useLayoutEffect(() => {
    void client.start();
  }, [client]);
  if (client.error) return h(DraftRecovery, { client, close: onAbandoned });
  if (client.receipt) return h(Receipt, { key: client.receipt, api, receipt: client.receipt, close: onAbandoned });
  if (!client.memory.open) return h("p", { role: "status" }, msg("submissionBusy"));
  return h(AuthorForm, {
    key: client.generation,
    api,
    remote: client.remote,
    locale,
    records: client.records,
    memory: client.memory,
    sidebar: client,
    draftRecord: client.records.find((r) => r.id === client.memory.recordId),
    onSubmitted,
    onAbandoned,
    onDenied: client.fail,
    onViewSubmission: (id) => client.showReceipt(id),
    onResubmit: (id) => client.resubmit(id),
  });
}

export function registerSubmissionSidebar(ctx, api, invoke) {
  const closing = new Map(),
    clients = new Map(),
    chat = registerSubmissionChat(ctx, api, openReceipt);
  const listeners = new Set();
  const currentId = () => ctx.uiSession.adapter.current.getSnapshot().key;
  let sequence = 0;
  function notify() {
    sequence++;
    for (const render of listeners) render();
  }
  function observe(render) {
    listeners.add(render);
    return () => listeners.delete(render);
  }
  const snapshot = () => sequence;
  const remote = (...args) => invoke(api.currentBinding(), ...args);
  const active = (sid) => currentId() === sid && !!ctx.sessions.binding(sid);
  function remove(sid) {
    const client = clients.get(sid);
    if (!client) return;
    clients.delete(sid);
    const done = client.close();
    closing.set(sid, done);
    void done.finally(() => {
      if (closing.get(sid) === done) closing.delete(sid);
    });
  }
  function openReceipt(sid, receipt) {
    if (!active(sid)) return;
    const client = get(sid);
    if (client.memory.open || client.loading) {
      // A historical receipt must not close the draft or interrupt a pending upload.
      if (!client.busy && !client.memory.attempt) client.previewReceipt = receipt;
      notify();
    } else {
      client.showReceipt(receipt);
    }
    ctx.sidebarRight.openTabIn(sid, kind);
  }
  function get(sid) {
    if (!clients.has(sid)) {
      const client = submissionController({
        sessionId: sid,
        page: newRequestId(),
        previousClose: closing.get(sid),
        api,
        remote,
        notify,
        reveal() {
          if (active(sid) && clients.get(sid) === client) ctx.sidebarRight.openTabIn(sid, kind);
        },
      });
      client.showReceipt = (receipt) => {
        client.previewReceipt = undefined;
        client.receipt = receipt;
        void client.close();
        notify();
      };
      client.resubmit = (recordId) => {
        client.memory = { open: true, recordId };
        client.generation++;
        notify();
      };
      client.repair = async (text) => {
        if (!active(sid)) throw { code: "workspace-denied" };
        const current = await client.ping();
        if (!current || !active(sid) || client.error) throw client.error ?? { code: "stale-operation" };
        return chat.repair(sid, msg("submissionRepairRevision", current) + "\n" + text);
      };
      clients.set(sid, client);
    }
    return clients.get(sid);
  }
  function Guide({ sid, useTabInfo }) {
    const { tab } = useTabInfo();
    useSyncExternalStore(observe, snapshot);
    useSyncExternalStore(subscribeLocale, displayLocale);
    const [allowed, setAllowed] = useState(false);
    const enabled = active(sid);
    useLayoutEffect(() => {
      if (!enabled) return;
      const abort = new AbortController();
      api.authorTargets(abort.signal).then(
        () => {
          if (!abort.signal.aborted) setAllowed(true);
        },
        () => {
          if (!abort.signal.aborted) setAllowed(false);
        },
      );
      return () => abort.abort();
    }, [sid, enabled]);
    if (!enabled || !allowed) return null;
    return h(
      "div",
      { className: "ms-plugin-market mp-guide" },
      h(
        Button,
        { "data-sidebar-right-guide-entry": kind, onClick: () => tab.actions.openTab(kind, { replaceTab: true }) },
        h(
          "svg",
          { width: 26, height: 26, viewBox: "0 0 26 26", fill: "currentColor", "aria-hidden": true },
          h("path", {
            d: "M7 6h3a2.5 2.5 0 1 1 5 0h3a1.6 1.6 0 0 1 1.6 1.6v3.1a2.5 2.5 0 1 1 0 5v3.1a1.6 1.6 0 0 1-1.6 1.6h-3.1a2.45 2.45 0 1 0-4.9 0H6.8a1.6 1.6 0 0 1-1.6-1.6v-3.2a2.45 2.45 0 1 0 0-4.9V7.6A1.6 1.6 0 0 1 7 6Z",
          }),
        ),
        h("span", null, h("span", null, msg("submissionGuideTitle")), h("small", null, msg("submissionGuideHint"))),
      ),
    );
  }
  function Pane({ sid, useTabInfo }) {
    const { tab } = useTabInfo();
    useSyncExternalStore(observe, snapshot);
    useSyncExternalStore(subscribeLocale, displayLocale);
    const client = ctx.sessions.binding(sid) ? get(sid) : null;
    useLayoutEffect(() => {
      if (client) client.reopening = false;
    }, [client]);
    if (!client) return h("p", null, msg("submissionDraftExpired"));
    const content = h(SubmissionPane, {
      client,
      api,
      locale: ctx.locale,
      onSubmitted: (receipt) => {
        chat.record(sid, receipt);
        client.showReceipt(receipt);
      },
      onAbandoned: () => {
        remove(sid);
        tab.actions.close();
      },
    });
    return h("div", { className: "mp-submission-seat" },
      h("div", { hidden: !!client.previewReceipt, className: "mp-submission-content" }, content),
      client.previewReceipt && h(Receipt, {
        key: client.previewReceipt, api, receipt: client.previewReceipt, back: true,
        close: () => { client.previewReceipt = undefined; notify(); },
      }));
  }
  ctx.effect(() =>
    ctx.sidebarRightTabs.register({
      id,
      kind,
      keepMounted: true,
      title: () => msg("submissionGuideTitle"),
      guide: [
        { id: "submit", order: 25, title: () => msg("submissionGuideTitle"), description: () => msg("submissionGuideHint") },
      ],
    }),
  );
  function Title() {
    useSyncExternalStore(subscribeLocale, displayLocale);
    return msg("submissionGuideTitle");
  }
  for (const [name, component] of [
    ["sidebar.right.pane.tab.title", Title],
    ["sidebar.right.pane.tab", Pane],
    ["sidebar.right.tab.guide.entry", Guide],
  ]) {
    ctx.slots.inject(name, () => ctx.slots.register({ name, key: id, inject: (sid) => ({ sid }) }, component));
  }
  // Native close handlers are synchronous and cannot veto a close. Restore the same draft before asking.
  ctx.effect(() =>
    ctx.sidebarRight.registerCloseHandler(kind, (sid) => {
      const client = clients.get(sid);
      if (!client || !active(sid) || client.error || client.receipt || !client.memory.open) {
        remove(sid);
        return;
      }
      client.previewReceipt = undefined;
      client.reopening = true;
      client.requestClose = !client.memory.attempt;
      queueMicrotask(() => {
        if (active(sid) && clients.get(sid) === client) {
          ctx.sidebarRight.openTabIn(sid, kind);
          notify();
        }
      });
    }),
  );
  ctx.effect(() => {
    const current = ctx.uiSession.adapter.current;
    let binding, stopEvents;
    const sync = () => {
      const sid = current.getSnapshot().key;
      const next = sid ? ctx.sessions.binding(sid) : undefined;
      if (next === binding) return;
      stopEvents?.();
      binding = next;
      notify();
      if (!next) return;
      const source = next.eventSource;
      stopEvents = source.subscribe(() => {
        const { change } = source.getSnapshot();
        if (change.kind !== "append" || !active(sid)) return;
        for (const { event } of change.entries) {
          if (
            !["tool/call", "tool/ptc-dispatch-start"].includes(event.type) ||
            !event.data.name?.startsWith("mothership_submission_")
          )
            continue;
          if (clients.get(sid)?.receipt) {
            if (event.data.name === "mothership_submission_get") {
              const lookup = submissionController({
                sessionId: sid,
                page: newRequestId(),
                api,
                remote,
                notify: () => {},
                reveal: () => {},
              });
              void lookup.handle(event.data.subCallId ?? event.data.callId).finally(() => lookup.close());
              continue;
            }
            remove(sid);
          }
          void get(sid).handle(event.data.subCallId ?? event.data.callId);
        }
      });
    };
    const clear = () => {
      for (const sid of clients.keys()) remove(sid);
      notify();
    };
    const stopCurrent = current.subscribe(sync),
      stopList = ctx.sessions.list.subscribe(sync);
    // A transport reconnect need not change the owner or Host. Revalidate before reusing the pinned draft.
    const revalidate = () => {
      if (!ctx.connection.generation.getSnapshot()) return;
      sync();
      for (const c of clients.values()) void c.ping();
    };
    const stopConnection = ctx.connection.generation.subscribe(revalidate);
    const timer = setInterval(revalidate, 45000);
    window.addEventListener("pagehide", clear);
    sync();
    return () => {
      clearInterval(timer);
      stopCurrent();
      stopList();
      stopConnection();
      stopEvents?.();
      window.removeEventListener("pagehide", clear);
      clear();
    };
  });
}
