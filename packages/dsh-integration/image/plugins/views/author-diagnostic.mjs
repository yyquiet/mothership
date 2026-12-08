import { createElement as h, useState } from "react";
import { Button } from "../view.mjs";
import { ResourceIcon } from "../../resources/view.mjs";

/** Actionable inspection guidance; failed clipboard access leaves selectable text instead of claiming success. */
export function AuthorDiagnostic({ value, busy, recheck, copyLabel = "复制诊断与修复说明" }) {
  const [copying, setCopying] = useState(false);
  const [copied, setCopied] = useState(false);
  const [manual, setManual] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  async function copy() {
    if (copying) return;
    setCopying(true);
    setCopied(false);
    setCopyFailed(false);
    try {
      await navigator.clipboard.writeText(value.copyText);
      setCopied(true);
      setManual(false);
    } catch {
      setCopyFailed(true);
      setManual(true);
    } finally {
      setCopying(false);
    }
  }
  return h("section", { className: "mp-diagnostic", role: "alert", "aria-label": "投稿检查未通过" },
    h("div", { className: "mp-diagnostic-title" }, h(ResourceIcon, { name: "info", size: 18 }), h("h3", null, value.title)),
    value.rule && h("div", { className: "mp-diagnostic-meta" }, h("span", null, "规则"), h("code", null, value.rule)),
    value.location && h("div", { className: "mp-diagnostic-meta" }, h("span", null, "位置"), h("code", null, value.location)),
    h("p", null, value.reason),
    h("strong", { className: "mp-diagnostic-label" }, "修复建议"),
    h("ol", null, ...value.suggestions.map((text, index) => h("li", { key: index }, text))),
    h("div", { className: "mp-diagnostic-actions" },
      h(Button, { onClick: copy, disabled: copying }, copied ? "已复制" : copyLabel),
      h(Button, { onClick: () => setManual(value => !value) }, manual ? "收起整改文本" : "查看整改文本"),
      recheck && h(Button, { onClick: recheck, disabled: busy }, busy ? "正在检查…" : "重新检查")),
    copied && h("p", { className: "mp-help", role: "status" }, "已复制，可粘贴给 DSH 修改插件，构建后再回来检查。"),
    manual && h("label", { className: "mp-diagnostic-manual" },
      h("span", null, copyFailed ? "自动复制未完成，请选中下方说明手动复制。" : "完整诊断与修复说明，可选中后手动复制。"),
      h("textarea", { readOnly: true, rows: 9, value: value.copyText, "aria-label": "可手动复制的诊断与修复说明", onFocus: event => event.target.select() })),
  );
}
