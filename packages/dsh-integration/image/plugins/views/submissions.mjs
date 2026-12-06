import { createElement as h, useLayoutEffect, useRef, useState } from "react";
import { Button, Dialog, Empty, Feedback, pluginDate, useMarketView } from "../view.mjs";

import { BundleContents } from "./bundle-contents.mjs";

const statuses = { pending: "待审核", published: "已发布", rejected: "已驳回", withdrawn: "已撤回" };

/** A terminal withdrawal closes the stale form and re-reads the author's records. */
export async function withdrawSubmission(state, row, api, settled) {
  await state.read("withdraw", (signal) => api.withdraw(row, signal));
  const status = state.getSnapshot().withdraw?.status;
  if (status === "ready" || status === "unavailable") settled(status);
}

/** Author-only browser records. A packaging extension may contribute its project form above the list. */
export function Submissions({ api, connection, AuthorForm, authorDraft }) {
  const [state, snapshot] = useMarketView(connection, api.submissions);
  const [id, setId] = useState(null);
  const [formKey, resetForm] = useState(0);
  const [confirm, setConfirm] = useState(false);
  const [success, setSuccess] = useState(null);
  const [withdrawUnavailable, setWithdrawUnavailable] = useState(false);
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
    setWithdrawUnavailable(false);
    setId(key);
    void state.read("detail", (s) => api.submission(key, s));
  };
  useLayoutEffect(() => {
    if (list?.status !== "ready") {
      setId(null);
      setConfirm(false);
    }
  }, [list]);
  const withdraw = async () => {
    if (submitting.current) return;
    submitting.current = true;
    try {
      await withdrawSubmission(state, row, api, (status) => {
        setWithdrawUnavailable(status === "unavailable");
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
  return h(
    "section",
    { className: "ms-plugin-market" },
    withdrawUnavailable && !snapshot.denied && h("p", { role: "status" }, "该投稿已不可用，已重新读取投稿记录。"),
    success &&
      list?.data?.some((row) => row.id === success && row.status === "pending") &&
      h("p", { role: "status" }, "投稿已进入待审核。"),
    AuthorForm &&
      list?.status === "ready" &&
      !snapshot.denied &&
      h(AuthorForm, {
        key: (resubmit?.id ?? "new") + ":" + formKey,
        api,
        records: list.data,
        memory,
        draftRecord: resubmit,
        onViewSubmission: open,
        onResubmit: resubmitRecord,
        onDenied: () => {
          authorDraft.clear();
          state.reset(true);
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
          null,
          h("div", { className: "mp-section-heading" }, h("h2", { className: "mp-section-title" }, "我的投稿记录"), h(Button, { onClick: refresh }, "刷新")),
          !list.data.length && h(Empty, { title: "还没有新的投稿", glyph: "↥" }, "选择已构建的项目，提交首个待审版本。"),
          !!list.data.length && h("div", { className: "mp-card mp-record-list" }, ...list.data.map((row) =>
            h(
              "article",
              { key: row.id, className: "mp-record" },
              h("div", { className: "mp-record-summary" }, h("strong", null, row.name), h("p", null, row.packageName, " · v", row.packageVersion), h("p", null, pluginDate(row.submittedAt, true))),
              h("span", { className: "mp-tag mp-tag-" + ({ pending: "warning", published: "success", rejected: "error" }[row.status] ?? "default") }, statuses[row.status]),
              h(Button, { link: true, onClick: () => open(row.id) }, "查看投稿"),
            ),
          )),
        ),
    id &&
      list?.status === "ready" &&
      h(
        Dialog,
        { title: "投稿详情", close, busy },
        !row
          ? h(Feedback, { result: detail, retry: () => open(id) })
          : h(
              "div",
              null,
              h("h3", null, row.name),
              h("p", null, row.packageName, " · v", row.packageVersion),
              h("p", null, "状态 · ", statuses[row.status]),
              h("p", null, "提交时间 · ", pluginDate(row.submittedAt, true)),
              h(BundleContents, { definition: row.definition }),
              h("h3", null, "更新说明"),
              h("p", null, row.notes || "无更新说明"),
              row.reason && h("p", null, "审核意见 · ", row.reason),
              AuthorForm &&
                ["rejected", "withdrawn"].includes(row.status) &&
                h(
                  Button,
                  {
                    onClick: () => {
                      resubmitRecord(row.id);
                    },
                  },
                  "重新提交",
                ),
              row.status === "pending" && h(Button, { onClick: () => setConfirm(true) }, "撤回投稿"),
            ),
        confirm &&
          row &&
          h(
            Dialog,
            {
              title: "撤回投稿",
              confirm: true,
              busy,
              close: () => setConfirm(false),
              footer: [
                h(Button, { key: "cancel", disabled: busy, onClick: () => setConfirm(false) }, "取消"),
                h(Button, { key: "submit", primary: true, disabled: busy, onClick: withdraw }, "确认撤回"),
              ],
            },
            h("p", null, "撤回 ", row.name, " v", row.packageVersion, " 的待审版本？"),
            snapshot.withdraw?.status === "error" && h("p", { role: "alert" }, "撤回失败，请关闭并刷新投稿状态。"),
          ),
      ),
  );
}
