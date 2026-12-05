import { publicPluginLocation } from "@mothership/plugins/sensitive-path";
import { createElement as h, useLayoutEffect, useRef, useState } from "react";
import { comparePluginVersions } from "@mothership/plugins/version";
import { Button, Dialog } from "../view.mjs";
import { createSubmissionAttempt, settleHiddenAuthorAttempt } from "../author-attempt.mjs";

const errors = {
  "maintainer-required": "此包已登记，当前账号无权投稿。",
  "upload-closed": "原上传意图已关闭，请重新确认此版本。",
  "unsafe-file": "项目含有链接、特殊文件或超限文件。",
  "sensitive-file": "项目含有秘密配置，请移除后重新检查。",
  "missing-entry": "找不到构建入口，请先在工作台完成构建。",
  "install-script": "包需要安装脚本，请提供已构建的插件。",
  "open-dependency": "运行依赖未随包交付，请检查依赖清单。",
  "dsh-version": "插件与当前 DSH 版本不兼容。",
  reserved: "该包名或配置行由工作台保留。",
  manifest: "原生 bundle 声明或依赖清单无效。",
  "archive-limit": "项目超过包检查上限。",
};
const message = (e) =>
  errors[e?.code] ??
  {
    401: "工作台访问已失效，请重新进入工作台。",
    403: "当前身份无权提交此版本。",
    409: "操作尚未确认或版本存在冲突，请重新核对。",
    410: "上传意图已到期，请重新确认此版本。",
    422: "包未通过平台校验，请重新选择项目。",
  }[e?.status] ??
  "未收到成功回执，请重试。";

function facts(row) {
  return h(
    "dl",
    { className: "mp-install-facts" },
    h("dt", null, "原生包名"),
    h("dd", null, row.packageName),
    h("dt", null, "包内版本"),
    h("dd", null, row.packageVersion),
    h("dt", null, "DSH 兼容范围"),
    h("dd", null, row.dshRange),
    h("dt", null, "归档大小"),
    h("dd", null, row.size, " 字节"),
    h("dt", null, "SHA-256"),
    h("dd", { className: "mp-hash" }, row.sha256),
  );
}

/** Author workflow in the native submissions tab. Only the browser intent and Host Remote bridge carry the one-use token. */
export function AuthorForm(props) {
  const { memory, onSubmitted } = props;
  const [settling, setSettling] = useState(() => memory.settling);
  useLayoutEffect(() => {
    if (!settling) return;
    let mounted = true;
    settling.then((receipt) => {
      if (!mounted) return;
      if (receipt?.submissionId) onSubmitted(receipt.submissionId);
      else setSettling(null);
    });
    return () => {
      mounted = false;
    };
  }, [settling, onSubmitted]);
  return settling ? h("p", { role: "status" }, "正在确认上次投稿状态…") : h(EditableAuthorForm, props);
}

function EditableAuthorForm({ api, remote, records, onSubmitted, onAbandoned, onDenied, draftRecord, memory }) {
  const saved = memory.recordId === draftRecord?.id ? memory : {};
  const [chosen, choose] = useState(saved.chosen ?? null),
    [projects, list] = useState([]),
    [candidate, inspect] = useState(null);
  const [name, setName] = useState(saved.name ?? draftRecord?.name ?? ""),
    [notes, setNotes] = useState(saved.notes ?? draftRecord?.notes ?? "");
  const pending = chosen && records.find((row) => row.status === "pending" && row.packageName === chosen.packageName);
  const textError =
    Array.from(name.trim()).length > 120
      ? "插件名称最多 120 个字符。"
      : Array.from(notes.trim()).length > 2000
        ? "更新说明最多 2000 个字符。"
        : "";
  const [limits, setLimits] = useState(null);
  const [dialog, show] = useState(saved.attempt ? "progress" : null),
    [discard, askDiscard] = useState(false),
    [busy, working] = useState(false);
  const [error, report] = useState(
      saved.attempt
        ? "上次投稿结果待确认，请重试。 " + saved.attempt.stage + " · 投稿编号 " + saved.attempt.operationId
        : "",
    ),
    [progress, step] = useState("");
  const request = useRef(null),
    attempt = useRef(saved.attempt),
    namedPackage = useRef(saved.chosen?.packageName ?? draftRecord?.packageName);
  const newer =
    !chosen ||
    ((!chosen.highest || comparePluginVersions(chosen.packageVersion, chosen.highest) > 0) &&
      records
        .filter((row) => row.status === "published" && row.packageName === chosen.packageName)
        .every((row) => comparePluginVersions(chosen.packageVersion, row.packageVersion) > 0));
  useLayoutEffect(() => {
    if (!pending) Object.assign(memory, { recordId: draftRecord?.id, name, notes, chosen, attempt: attempt.current });
  }, [memory, pending, draftRecord, name, notes, chosen, dialog]);
  const dirty = !pending && !!(name || notes || chosen);
  useLayoutEffect(
    () => () => {
      request.current?.abort();
      request.current = null;
      if (attempt.current) void settleHiddenAuthorAttempt(memory, attempt.current);
    },
    [],
  );
  useLayoutEffect(() => {
    const guard = (event) => {
      if (dirty || busy) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [dirty, busy]);

  async function action(fn) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    working(true);
    report("");
    try {
      await fn(controller.signal);
    } catch (e) {
      if (!controller.signal.aborted) {
        if ([401, 403].includes(e?.status)) {
          for (const key of Object.keys(memory)) delete memory[key];
          onDenied();
        } else {
          const location = publicPluginLocation(e?.location);
          report(
            message(e) +
              (location ? " 位置：" + location : "") +
              (attempt.current ? " " + attempt.current.stage + " · 投稿编号 " + attempt.current.operationId : ""),
          );
        }
        if (attempt.current && [410, 422].includes(e?.status)) {
          attempt.current = null;
          show("confirm");
        }
      }
    } finally {
      if (request.current === controller) {
        request.current = null;
        working(false);
      }
    }
  }
  function openPicker() {
    show("picker");
    inspect(chosen);
    void action(async (signal) => {
      const [rows, policy] = await Promise.all([remote("projects", {}, signal), remote("limits", {}, signal)]);
      signal.throwIfAborted();
      list(rows);
      setLimits(policy);
      if (!rows.length) report("工作台中没有可选项目。");
    });
  }
  async function resolveTarget(preview, signal) {
    try {
      const target = await api.target(preview.packageName, signal);
      signal.throwIfAborted();
      return { ...preview, resourceId: target.resourceId, highest: target.highest };
    } catch (error) {
      if (error?.status === 403) throw { code: "maintainer-required" };
      throw error;
    }
  }
  function checkProject(id) {
    inspect(null);
    void action(async (signal) => {
      const next = await remote("preview", { projectId: id }, signal);
      signal.throwIfAborted();
      inspect(await resolveTarget(next, signal));
    });
  }
  function closePicker() {
    if (candidate && candidate.sha256 !== chosen?.sha256) askDiscard(true);
    else {
      request.current?.abort();
      show(null);
      report("");
    }
  }
  function pick() {
    choose(candidate);
    if (namedPackage.current !== candidate.packageName) setName(candidate.name);
    namedPackage.current = candidate.packageName;
    inspect(null);
    show(null);
    report("");
  }
  function confirm() {
    report("");
    step("");
    attempt.current = createSubmissionAttempt({
      api,
      remote,
      preview: chosen,
      fields: {
        name: name.trim(),
        notes: notes.trim(),
        resourceId: chosen.resourceId ?? null,
      },
    });
    show("confirm");
  }
  function submit() {
    if (!attempt.current) {
      confirm();
    }
    show("progress");
    void action(async (signal) => {
      const result = await attempt.current.run(signal, (label) => {
        if (!signal.aborted) step(label);
      });
      signal.throwIfAborted();
      attempt.current = null;
      if (result.changed) {
        choose(null);
        inspect(null);
        show("picker");
        inspect(await resolveTarget(result.changed, signal));
        report("项目文件已变更，请重新核对发布文件。");
        return;
      }
      complete(result.submissionId);
    });
  }
  function complete(id) {
    for (const key of Object.keys(memory)) delete memory[key];
    onSubmitted(id);
  }
  async function abandon() {
    await action(async (signal) => {
      const result = await attempt.current?.cancel();
      signal.throwIfAborted();
      attempt.current = null;
      show(null);
      if (result?.submissionId) complete(result.submissionId);
      else onAbandoned();
    });
  }
  const shown = pending ?? chosen;
  return h(
    "div",
    { className: "mp-author" },
    h("h3", null, "提交新版本"),
    h(
      "div",
      { className: "mp-card" },
      h(
        "div",
        { className: "mp-tools" },
        h("strong", null, shown ? shown.name : "选择已构建的插件项目"),
        h(Button, { onClick: openPicker }, chosen ? "查看 / 重新选择" : "选择项目"),
      ),
      h("p", null, pending ? "当前版本待审核，可先撤回再修改。" : "选择工作台中的插件目录，预览实际发布文件。"),
      h(
        "div",
        { className: "mp-author-grid" },
        h(
          "label",
          null,
          "插件名称",
          h("input", {
            value: pending?.name ?? name,
            disabled: !!pending || !chosen,
            onChange: (e) => setName(e.target.value),
          }),
        ),
        h("label", null, "包内版本", h("input", { readOnly: true, value: shown?.packageVersion ?? "" })),
        h(
          "label",
          { className: "mp-wide" },
          "原生包名",
          h("input", { readOnly: true, value: shown?.packageName ?? "" }),
        ),
        h(
          "label",
          { className: "mp-wide" },
          "本次更新说明",
          h("textarea", {
            value: pending?.notes ?? notes,
            disabled: !!pending,
            placeholder: "说明功能变化、兼容性和使用影响",
            onChange: (e) => setNotes(e.target.value),
          }),
        ),
      ),
      !pending && textError && h("p", { role: "alert" }, textError),
      !newer && h("p", { role: "alert" }, "包版本必须高于已经发布的最高版本。"),
      h(
        "div",
        { className: "mp-foot" },
        h("small", null, "包、依赖和更新说明将随投稿冻结。"),
        h(
          Button,
          {
            primary: true,
            disabled: !!pending || !!textError || !chosen || !newer || !name.trim() || !notes.trim(),
            onClick: confirm,
          },
          pending ? "当前版本待审核" : "提交审核",
        ),
      ),
    ),
    dialog === "picker" &&
      h(
        Dialog,
        {
          title: "选择已构建项目",
          close: closePicker,
          busy: false,
          footer: [
            h(
              Button,
              {
                key: "cancel",
                onClick: () => {
                  request.current?.abort();
                  closePicker();
                },
              },
              "取消",
            ),
            h(Button, { key: "pick", primary: true, disabled: busy || !candidate, onClick: pick }, "使用这个项目"),
          ],
        },
        h("p", null, "发布前检查实际文件。构建由作者在工作台完成。"),
        limits &&
          h(
            "p",
            null,
            "投稿上限 · 压缩 ",
            limits.compressedBytes,
            " B · 解包 ",
            limits.unpackedBytes,
            " B · 单文件 ",
            limits.fileBytes,
            " B · 文件数 ",
            limits.files,
          ),
        h(
          "div",
          { className: "mp-projects" },
          projects.map((p) =>
            h(Button, { key: p.id, disabled: busy, onClick: () => checkProject(p.id) }, p.label, " · ", p.location),
          ),
        ),
        busy && h("p", { role: "status" }, "正在检查项目…"),
        candidate &&
          h(
            "section",
            null,
            h("h3", null, "发布文件预览"),
            facts(candidate),
            h(
              "ul",
              { className: "mp-files" },
              candidate.files.map((f) =>
                h("li", { key: f.path }, h("code", null, f.path), h("small", null, f.size, " B")),
              ),
            ),
            h("p", null, "✓ 原生 bundle 与兼容声明\n✓ 运行依赖已随包\n✓ 无需执行安装脚本"),
          ),
        error && h("p", { role: "alert" }, error),
        discard &&
          h(
            Dialog,
            {
              title: "放弃本次项目选择？",
              confirm: true,
              close: () => askDiscard(false),
              footer: [
                h(Button, { key: "keep", onClick: () => askDiscard(false) }, "继续查看"),
                h(
                  Button,
                  {
                    key: "drop",
                    onClick: () => {
                      askDiscard(false);
                      show(null);
                      report("");
                      inspect(null);
                    },
                  },
                  "放弃选择",
                ),
              ],
            },
            h("p", null, "已确认的项目和更新说明将保留。"),
          ),
      ),
    dialog === "confirm" &&
      h(
        Dialog,
        {
          title: "提交此版本审核？",
          confirm: true,
          close: () => {
            attempt.current = null;
            show(null);
          },
          footer: [
            h(
              Button,
              {
                key: "back",
                onClick: () => {
                  attempt.current = null;
                  show(null);
                },
              },
              "取消",
            ),
            h(Button, { key: "send", primary: true, onClick: submit }, "提交审核"),
          ],
        },
        h("strong", null, name, " v", chosen.packageVersion),
        h("p", null, notes),
        h("p", null, "提交后包、依赖和更新说明冻结，修改需要撤回后重新投稿。"),
        error && h("p", { role: "alert" }, error),
      ),
    dialog === "progress" &&
      h(
        Dialog,
        {
          title: "提交插件版本",
          confirm: true,
          busy,
          close: abandon,
          footer: error && [
            h(Button, { key: "cancel", disabled: busy, onClick: abandon }, "取消"),
            h(Button, { key: "retry", disabled: busy, primary: true, onClick: submit }, "重试"),
          ],
        },
        h("p", { role: "status" }, progress),
        error && h("p", { role: "alert" }, error),
      ),
  );
}
