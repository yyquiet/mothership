import { createElement as h, useEffect, useLayoutEffect, useState } from "react";
import { msg, displayLocale } from "../../locale.mjs";
import { ResourceIcon } from "../../resources/view.mjs";
import { Button, Notice, pluginDate } from "../view.mjs";

const statuses = {
  pending: ["pendingReview", "warning", "clock"],
  published: ["published", "success", "check"],
  rejected: ["rejected", "error", "info"],
  withdrawn: ["withdrawn", "neutral", "history"],
};

function Status({ status }) {
  const [label, tone, name] = statuses[status];
  return h("span", { className: "mp-slip-status mp-tag mp-tag-" + tone },
    h(ResourceIcon, { name, size: 14 }), msg(label));
}

function Identity({ row, compact }) {
  return h("span", { className: "mp-slip-identity" },
    h("span", { className: "mp-slip-icon" }, h(ResourceIcon, { name: "plugin", size: compact ? 24 : 27 })),
    h("span", { className: "mp-slip-text" },
      h("span", { className: "mp-slip-name" }, row.name, h("span", { className: "mp-slip-version" }, "v" + row.packageVersion)),
      compact
        ? h("span", { className: "mp-slip-stamp" },
            h(ResourceIcon, { name: "check", size: 15 }), msg("submissionChatReceipt"),
            h("time", { dateTime: row.submittedAt, title: pluginDate(row.submittedAt, true) },
              " ·  " + new Date(row.submittedAt).toLocaleTimeString(displayLocale(), {
                timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
              })))
        : h("span", { className: "mp-slip-package mp-mono" }, row.packageName)));
}

export function CompactReceipt({ row, open }) {
  return h(Button, { className: "mp-slip-quick", onClick: () => open(row.id), title: msg("submissionDetails") },
    h(Identity, { row, compact: true }), h(Status, { status: row.status }), h(ResourceIcon, { name: "next", size: 17 }));
}

function CopyNumber({ id }) {
  const [feedback, setFeedback] = useState();
  useEffect(() => {
    if (!feedback) return;
    const timer = setTimeout(() => setFeedback(undefined), 3500);
    return () => clearTimeout(timer);
  }, [feedback]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(id);
      setFeedback("copied");
    } catch {
      setFeedback("submissionReceiptManual");
    }
  }
  return h("dd", { className: "mp-slip-number" },
    h("span", { className: "mp-mono" }, id),
    h(Button, { title: msg("submissionReceiptCopy"), "aria-label": msg("submissionReceiptCopy"), onClick: copy },
      h(ResourceIcon, { name: feedback === "copied" ? "check" : "copy", size: 16 })),
    feedback && h("small", { role: "status" }, msg(feedback)));
}

export function ReceiptDetails({ row }) {
  const pending = row.status === "pending";
  return h("div", null,
    h("header", { className: "mp-slip-top" },
      h("span", { className: "mp-slip-ok" }, h(ResourceIcon, { name: pending ? "tick" : "history", size: 20 })),
      h("h2", null, msg(pending ? "submissionReceiptSuccess" : "submissionDetails")),
      h(Status, { status: row.status })),
    h("div", { className: "mp-slip-detail" },
      h(Identity, { row }),
      h("dl", { className: "mp-slip-facts" },
        h("dt", null, msg("submissionReceiptTime")),
        h("dd", null, h("time", { dateTime: row.submittedAt }, pluginDate(row.submittedAt, true))),
        h("dt", null, msg("submissionReceiptNumber")), h(CopyNumber, { id: row.id })),
      row.notes && h("section", { className: "mp-slip-notes" },
        h("h3", null, msg("submissionReceiptNotes")), h("p", null, row.notes))));
}

/** Recheck the active user's access each time a historical receipt is opened. */
export function Receipt({ api, receipt, close, back }) {
  const [row, setRow] = useState();
  const [error, fail] = useState();
  const [revision, retry] = useState(0);
  useLayoutEffect(() => {
    const abort = new AbortController();
    fail(null);
    api.submission(receipt, abort.signal).then(
      value => { if (!abort.signal.aborted) setRow(value); },
      e => { if (!abort.signal.aborted) fail(e); },
    );
    return () => abort.abort();
  }, [api, receipt, revision]);
  return h("div", { className: "ms-plugin-market mp-slip-pane" },
    h("article", { className: "mp-slip-card" },
      row ? h(ReceiptDetails, { row }) : h("div", { className: "mp-slip-detail", role: "status" },
        error ? h(Notice, { title: msg("couldNotLoadTryAgainLater") },
          h(Button, { onClick: () => retry(n => n + 1) }, msg("retry"))) : msg("loading")),
      h("footer", null, h("span", null, msg("submissionReceiptHint")),
        h(Button, { onClick: close }, msg(back ? "submissionReturnToDraft" : "close")))));
}
