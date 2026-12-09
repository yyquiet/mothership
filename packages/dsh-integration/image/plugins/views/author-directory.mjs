import { createElement as h, useLayoutEffect, useRef, useState } from "react";
import { Button, Dialog, Empty } from "../view.mjs";

/** Browses only Host-issued workbench directory identities; no editable path or local computer picker. */
export function AuthorDirectoryPicker({ remote, selectedId, close, choose }) {
  const [listing, setListing] = useState(null), [busy, setBusy] = useState(false), [error, setError] = useState(false);
  const request = useRef(null), current = useRef(selectedId);
  async function load(id) {
    request.current?.abort();
    const controller = new AbortController(); request.current = controller; current.current = id;
    setBusy(true); setError(false);
    try {
      const next = await remote("directories", { directoryId: id }, controller.signal);
      if (!controller.signal.aborted) setListing(next);
    } catch { if (!controller.signal.aborted) setError(true); }
    finally { if (request.current === controller && !controller.signal.aborted) setBusy(false); }
  }
  useLayoutEffect(() => { void load(selectedId); return () => request.current?.abort(); }, []);
  async function confirm() {
    if (!listing?.id || busy) return;
    const controller = new AbortController(); request.current = controller; setBusy(true); setError(false);
    try {
      const result = await remote("find-projects", { directoryId: listing.id }, controller.signal);
      if (!controller.signal.aborted) { choose(result, { id: listing.id, path: listing.path }); close(); }
    } catch { if (!controller.signal.aborted) setError(true); }
    finally { if (request.current === controller && !controller.signal.aborted) setBusy(false); }
  }
  return h(Dialog, { title: "选择工作台目录", subtitle: "投稿 / 从指定目录查找", confirm: true, className: "mp-directory-picker",
    close, busy, footer: [h(Button, { key: "cancel", disabled: busy, onClick: close }, "取消"),
      h(Button, { key: "choose", primary: true, disabled: busy || error || !listing?.id, onClick: confirm }, busy ? "正在读取…" : "选择此目录并查找")] },
    h("p", { className: "mp-help" }, "选择当前工作台的目录，不是电脑本地文件夹。查找范围为所选目录自身和直接子目录，最多向下 1 层。"),
    h("div", { className: "mp-directory-location" }, h("code", null, listing?.path || "工作台目录"),
      listing?.id && h(Button, { link: true, disabled: busy, onClick: () => load(listing.parentId) }, "上一级")),
    error ? h("div", { role: "alert" }, h("p", null, "目录读取失败，请重试或返回上一级。"),
      h(Button, { disabled: busy, onClick: () => load(current.current) }, "重试"),
      h(Button, { disabled: busy, onClick: () => load(listing?.parentId) }, "返回上一级")) :
      busy ? h("p", { role: "status" }, "正在读取目录…") :
        listing && h("div", { className: "mp-directory-entries" }, ...listing.entries.map(entry =>
          h("div", { key: entry.id, className: "mp-directory-entry" }, h("span", null, "▱　", entry.name),
            h(Button, { link: true, onClick: () => load(entry.id), "aria-label": "进入 " + entry.name }, "进入"))),
          !listing.entries.length && h(Empty, { title: "没有下级目录" }, "可以直接选择当前目录。")),
    listing?.partial && h("p", { className: "mp-help" }, "已显示部分目录，达到本次读取上限。请选择更小范围继续。"));
}

