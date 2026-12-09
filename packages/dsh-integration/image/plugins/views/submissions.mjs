import { createElement as h, useLayoutEffect, useRef, useState } from "react";
import { Button, Dialog, Empty, Feedback, pluginDate, useMarketView } from "../view.mjs";

import { BundleContents, FrozenBundleDetails } from "./bundle-contents.mjs";
import { componentCount } from "./author-steps.mjs";
import { SourceCodePanel } from "./source-code.mjs";

const statuses = { pending: "待审核", published: "已发布", rejected: "已驳回", withdrawn: "已撤回" };

/** A terminal withdrawal closes the stale form and re-reads the author's records. */
export async function withdrawSubmission(state, row, api, settled) {
  await state.read("withdraw", (signal) => api.withdraw(row, signal));
  const status = state.getSnapshot().withdraw?.status;
  if (status === "ready" || status === "unavailable") settled(status);
}

/** Author-only browser records. A packaging extension may contribute its project form above the list. */
export function Submissions({ api, connection, AuthorForm, authorDraft }) {
  const { state, snapshot, section, position } = useMarketView(connection, api.submissions);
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
        setNotice(withdrawn ? "该投稿已撤回，可在投稿记录中查看。" : "该投稿已不可用，已重新读取投稿记录。");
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
        setNotice(status === "unavailable" ? "该投稿已不可用，已重新读取投稿记录。" : null);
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
    { className: "ms-plugin-market", ref: section },
    notice && !snapshot.denied && h("p", { role: "status" }, notice),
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
          { className: "mp-submission-records" },
          h("div", { className: "mp-section-heading" }, h("h2", { className: "mp-section-title" }, "我的投稿记录"), h(Button, { onClick: refresh }, "刷新")),
          !list.data.length && h(Empty, { title: "还没有新的投稿", glyph: "↥" }, "选择已构建的项目，提交首个待审版本。"),
          !!list.data.length && h("div", { className: "mp-record-table" }, h("table", null,
            h("thead", null, h("tr", null, ...["插件 / 原生包名", "投稿版本", "状态", "提交时间", "操作"].map(label => h("th", { key: label, scope: "col" }, label)))),
            h("tbody", null, ...list.data.map((row) =>
            h(
              "tr",
              { key: row.id },
              h("td", { className: "mp-record-summary" }, h("strong", null, row.name), h("p", { className: "mp-mono" }, row.packageName)),
              h("td", null, "v" + row.packageVersion, h("small", { className: "mp-cell-note" }, componentCount(row.definition?.components))),
              h("td", null, h("span", { className: "mp-tag mp-tag-" + ({ pending: "warning", published: "success", rejected: "error" }[row.status] ?? "default") }, statuses[row.status])),
              h("td", { className: "mp-record-date" }, pluginDate(row.submittedAt), h("small", { className: "mp-cell-note" }, new Date(row.submittedAt).toLocaleTimeString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false }))),
              h("td", null, h(Button, { link: true, onClick: () => open(row.id) }, "查看投稿")),
            ),
          )))),
        ),
    id &&
      (list?.status === "ready" || (position.current && !snapshot.denied)) &&
      h(
        Dialog,
        { title: "投稿详情", subtitle: "插件 / 我的投稿 / 投稿记录", className: "mp-submission-drawer", close, busy,
          restorePosition: row ? position : undefined,
          footer: row && [h(Button, { key: "back", disabled: busy, onClick: close }, "返回我的投稿"),
            row.status === "pending" ? h(Button, { key: "withdraw", disabled: busy, onClick: () => setConfirm(true) }, "撤回投稿") :
              AuthorForm && ["rejected", "withdrawn"].includes(row.status) && h(Button, { key: "resubmit", primary: true, "aria-label": "重新提交", onClick: () => resubmitRecord(row.id) }, "修改后重新提交")] },
        !row
          ? h(Feedback, { result: detail ?? { status: "loading" }, retry: () => open(id) })
          : h(
              "div",
              null,
              row.id === success && h("div", { className: "mp-submission-success", role: "status" }, h("span", { "aria-hidden": true }, "✓"), h("div", null, h("strong", null, "已提交审核"), h("p", { className: "mp-help" }, "所有组件已包含在同一份待审版本中。"))),
              h("div", { className: "mp-submission-status" }, h("h3", null, row.name), h("span", { className: "mp-tag mp-tag-" + ({ pending: "warning", published: "success", rejected: "error" }[row.status] ?? "default") }, statuses[row.status])),
              h("p", { className: "mp-mono mp-help" }, row.packageName, " · v", row.packageVersion),
              h("div", { className: "mp-submission-frozen-note" }, h("strong", null, row.status === "pending" ? "本次内容已冻结" : row.status === "rejected" ? "审核未通过" : "历史投稿只读"), h("p", { className: "mp-help" }, row.status === "pending" ? "需要修改时请先撤回，再重新准备。" : "名称、组件、包内文件与说明均为该次提交的冻结内容。")),
              h("dl", { className: "mp-author-facts" }, h("div", null, h("dt", null, "组件数量"), h("dd", null, componentCount(row.definition?.components) + " · 1 个 Bundle")), h("div", null, h("dt", null, "提交时间"), h("dd", null, pluginDate(row.submittedAt, true)))),
              h(BundleContents, { definition: row.definition }),
              h(SourceCodePanel, { sources: row.sourceCode, frozen: true }),
              h("h3", null, "更新说明"),
              h("p", null, row.notes || "无更新说明"),
              row.reason && h("p", null, "审核意见 · ", row.reason),
              h(FrozenBundleDetails, { definition: row.definition }),
              h("p", { className: "mp-help mp-submission-note" }, "提交审核不会自动安装，也不会改变现有发布版本或组织授权。"),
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
