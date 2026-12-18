import { pluginFeedback } from "../feedback.mjs";
import { msg, displayLocale, subscribeLocale } from "../../locale.mjs";
import { useSyncExternalStore, createElement as h, useLayoutEffect, useRef, useState } from "react";
import { Button, Dialog, Empty, Feedback, pluginDate, useMarketView } from "../view.mjs";

import { BundleContents, FrozenBundleDetails } from "./bundle-contents.mjs";
import { componentCount } from "./author-steps.mjs";
import { SourceCodePanel } from "./source-code.mjs";

const statuses = { get pending() { return msg("pendingReview"); }, get published() { return msg("published"); }, get rejected() { return msg("rejected"); }, get withdrawn() { return msg("withdrawn"); } };

/** A terminal withdrawal closes the stale form and re-reads the author's records. */
export async function withdrawSubmission(state, row, api, settled) {
  await state.read("withdraw", (signal) => api.withdraw(row, signal));
  const status = state.getSnapshot().withdraw?.status;
  if (status === "ready" || status === "unavailable") settled(status);
}

/** Author-only browser records. A packaging extension may contribute its project form above the list. */
export function Submissions({ api, connection, AuthorForm, authorDraft }) {
  useSyncExternalStore(subscribeLocale, displayLocale);
  const { state, snapshot, section, position, onDenied } = useMarketView(connection, api.submissions);
  const [id, setId] = useState(null);
  const [formKey, resetForm] = useState(0);
  const [confirm, setConfirm] = useState(false);
  const [success, setSuccess] = useState(null);
  const [notice, setNotice] = useState(null);
  const selectedStatus = useRef(null);
  const submitting = useRef(false);
  const list = snapshot.list,
    detail = snapshot.detail,
    row = detail?.data;
  const memory = AuthorForm && list?.status === "ready" && !snapshot.denied ? authorDraft.get() : null;
  const resubmit =
    memory?.recordId &&
    list.data.find((row) => row.id === memory.recordId && ["rejected", "withdrawn"].includes(row.status));
  useLayoutEffect(() => {
    if (snapshot.denied) authorDraft.clear();
  }, [snapshot.denied, authorDraft]);
  const close = () => {
    position.current = null;
    setId(null);
    setConfirm(false);
    state.clear("detail");
    state.clear("withdraw");
  };
  const refresh = () => {
    close();
    void state.read("list", api.submissions);
  };
  const open = (key) => {
    position.current = null;
    setNotice(null);
    selectedStatus.current = state.getSnapshot().list?.data?.find(record => record.id === key)?.status;
    setId(key);
    void state.read("detail", (s) => api.submission(key, s));
  };
  useLayoutEffect(() => {
    if (list?.status !== "ready") {
      if (!position.current || snapshot.denied) setId(null);
      setConfirm(false);
    } else if (id) {
      const record = list.data.find(record => record.id === id);
      const withdrawn = selectedStatus.current === "pending" && (record?.status === "withdrawn" || row?.status === "withdrawn");
      if (!record || withdrawn || detail?.status === "unavailable") {
        setNotice(withdrawn ? "submissionWithdrawnViewItInSubmissionHistory" : "submissionUnavailableHistoryRefreshed");
        close();
      } else if (!detail) {
        void state.read("detail", signal => api.submission(id, signal));
      }
    }
  }, [id, list, detail, snapshot.denied]);
  const withdraw = async () => {
    if (submitting.current) return;
    submitting.current = true;
    try {
      await withdrawSubmission(state, row, api, (status) => {
        setNotice(status === "unavailable" ? "submissionUnavailableHistoryRefreshed" : null);
        refresh();
      });
    } finally {
      submitting.current = false;
    }
  };
  function resubmitRecord(id) {
    if (memory.recordId !== id) { authorDraft.clear(); authorDraft.get().recordId = id; }
    close(); resetForm(key => key + 1);
  }
  const busy = snapshot.withdraw?.status === "loading";
  if (snapshot.denialPending || snapshot.denial)
    return h("section", { className: "ms-plugin-market", ref: section },
      h("div", { className: "mp-feedback", role: "status" }, snapshot.denialPending ? msg("loading")
        : pluginFeedback(snapshot.denial, "accessExpiredReopenTheWorkspace")));
  return h(
    "section",
    { className: "ms-plugin-market", ref: section },
    notice && !snapshot.denied && h("p", { role: "status" }, msg(notice)),
    success &&
      list?.data?.some((row) => row.id === success && row.status === "pending") &&
      h("p", { role: "status" }, msg("submissionAwaitingReview")),
    AuthorForm &&
      list?.status === "ready" &&
      !snapshot.denied &&
      h(AuthorForm, {
        key: state.generation + ":" + (resubmit?.id ?? "new") + ":" + formKey,
        api,
        records: list.data,
        memory,
        draftRecord: resubmit,
        onViewSubmission: open,
        onResubmit: resubmitRecord,
        onDenied: error => {
          if (onDenied(error)) authorDraft.clear();
        },
        onAbandoned: () => {
          authorDraft.clear();
          resetForm(key => key + 1);
          refresh();
        },
        onSubmitted: (id) => {
          setSuccess(id);
          authorDraft.clear();
          resetForm(key => key + 1);
          close();
          void state.read("list", api.submissions).then(() => {
            const latest = state.getSnapshot();
            if (!latest.denied && latest.list?.status === "ready" && latest.list.data.some(row => row.id === id)) open(id);
          });
        },
      }),
    list?.status !== "ready"
      ? h(Feedback, { result: list, denied: snapshot.denied, retry: refresh })
      : h(
          "div",
          { className: "mp-submission-records" },
          h("div", { className: "mp-section-heading" }, h("h2", { className: "mp-section-title" }, msg("mySubmissionHistory")), h(Button, { onClick: refresh }, msg("refresh"))),
          !list.data.length && h(Empty, { title: msg("noSubmissionsYet2"), glyph: "↥" }, msg("chooseABuiltProjectAndSubmitYour")),
          !!list.data.length && h("div", { className: "mp-record-table" }, h("table", null,
            h("thead", null, h("tr", null, ...[msg("pluginNativePackage"), msg("submittedVersion"), msg("status"), msg("submitted"), msg("actions")].map(label => h("th", { key: label, scope: "col" }, label)))),
            h("tbody", null, ...list.data.map((row) =>
            h(
              "tr",
              { key: row.id },
              h("td", { className: "mp-record-summary" }, h("strong", null, row.name), h("p", { className: "mp-mono" }, row.packageName)),
              h("td", null, "v" + row.packageVersion, h("small", { className: "mp-cell-note" }, componentCount(row.definition?.components))),
              h("td", null, h("span", { className: "mp-tag mp-tag-" + ({ pending: "warning", published: "success", rejected: "error" }[row.status] ?? "default") }, statuses[row.status])),
              h("td", { className: "mp-record-date" }, pluginDate(row.submittedAt), h("small", { className: "mp-cell-note" }, new Date(row.submittedAt).toLocaleTimeString(displayLocale(), { timeZone: "Asia/Shanghai", hour12: false }))),
              h("td", null, h(Button, { link: true, onClick: () => open(row.id) }, msg("viewSubmission"))),
            ),
          )))),
        ),
    id &&
      (list?.status === "ready" || (position.current && !snapshot.denied)) &&
      h(
        Dialog,
        { title: msg("submissionDetails"), subtitle: msg("pluginsMySubmissionsHistory"), className: "mp-submission-drawer", close, busy,
          restorePosition: row ? position : undefined,
          footer: row && [h(Button, { key: "back", disabled: busy, onClick: close }, msg("backToMySubmissions")),
            row.status === "pending" ? h(Button, { key: "withdraw", disabled: busy, onClick: () => setConfirm(true) }, msg("withdrawSubmission")) :
              AuthorForm && ["rejected", "withdrawn"].includes(row.status) && h(Button, { key: "resubmit", primary: true, "aria-label": msg("resubmit"), onClick: () => resubmitRecord(row.id) }, msg("editAndResubmit2"))] },
        !row
          ? h(Feedback, { result: detail ?? { status: "loading" }, retry: () => open(id) })
          : h(
              "div",
              null,
              row.id === success && h("div", { className: "mp-submission-success", role: "status" }, h("span", { "aria-hidden": true }, "✓"), h("div", null, h("strong", null, msg("submittedForReview")), h("p", { className: "mp-help" }, msg("allComponentsAreIncludedInOneVersion")))),
              h("div", { className: "mp-submission-status" }, h("h3", null, row.name), h("span", { className: "mp-tag mp-tag-" + ({ pending: "warning", published: "success", rejected: "error" }[row.status] ?? "default") }, statuses[row.status])),
              h("p", { className: "mp-mono mp-help" }, row.packageName, " · v", row.packageVersion),
              h("div", { className: "mp-submission-frozen-note" }, h("strong", null, row.status === "pending" ? msg("contentsLocked") : row.status === "rejected" ? msg("reviewFailed") : msg("readOnlySubmissionHistory")), h("p", { className: "mp-help" }, row.status === "pending" ? msg("withdrawBeforeMakingChanges") : msg("nameComponentsFilesAndNotesArePreserved"))),
              h("dl", { className: "mp-author-facts" }, h("div", null, h("dt", null, msg("componentCount")), h("dd", null, componentCount(row.definition?.components) + msg("text1Bundle"))), h("div", null, h("dt", null, msg("submitted")), h("dd", null, pluginDate(row.submittedAt, true)))),
              h(BundleContents, { definition: row.definition }),
              h(SourceCodePanel, { sources: row.sourceCode, frozen: true }),
              h("h3", null, msg("releaseNotes2")),
              h("p", null, row.notes || msg("noReleaseNotes")),
              row.reason && h("p", null, msg("reviewFeedback"), row.reason),
              h(FrozenBundleDetails, { definition: row.definition }),
              h("p", { className: "mp-help mp-submission-note" }, msg("submittingDoesNotInstallThePluginOr")),
            ),
        confirm &&
          row &&
          h(
            Dialog,
            {
              title: msg("withdrawSubmission"),
              confirm: true,
              busy,
              close: () => setConfirm(false),
              footer: [
                h(Button, { key: "cancel", disabled: busy, onClick: () => setConfirm(false) }, msg("cancel")),
                h(Button, { key: "submit", primary: true, disabled: busy, onClick: withdraw }, msg("confirmWithdrawal")),
              ],
            },
            h("p", null, msg("withdrawPendingVersionOf"), row.name, " v", row.packageVersion, msg("confirmend")),
            snapshot.withdraw?.status === "error" && h("div", { role: "alert" }, pluginFeedback(snapshot.withdraw.failure, "couldNotWithdrawCloseAndRefreshThe")),
          ),
      ),
  );
}
