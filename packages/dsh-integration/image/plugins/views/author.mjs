import { publicPluginLocation } from "@mothership/plugins/sensitive-path";
import { describePluginDiagnostic } from "@mothership/plugins/diagnostics";
import { createElement as h, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { comparePluginVersions } from "@mothership/plugins/version";
import { Button, Dialog, Empty, Notice } from "../view.mjs";
import { ResourceIcon } from "../../resources/view.mjs";
import { formatPluginSize } from "../format.mjs";
import { createSubmissionAttempt, settleHiddenAuthorAttempt } from "../author-attempt.mjs";
import { AuthorDiagnostic } from "./author-diagnostic.mjs";

const errors = {
  "maintainer-required": "此包已登记，当前账号无权投稿。",
  "upload-closed": "原上传意图已关闭，请重新确认此版本。",
  "unsafe-file": "项目含有链接、特殊文件或超限文件。",
  "unknown-project": "无法读取所选项目。请确认插件仍已安装，且项目位于当前工作台的 home 或 workspace 目录中。",
  "source-changed": "项目文件已变化，请重新选择并检查。",
  "pack-failed": "无法生成发布包，请检查 package.json 的发布配置后重试。",
  "sensitive-file": "项目含有秘密配置，请移除后重新检查。",
  "missing-entry": "找不到构建入口，请先在工作台完成构建。",
  "install-script": "包需要安装脚本，请提供已构建的插件。",
  "open-dependency": "运行依赖或模块加载方式未通过分发检查，请核对依赖声明和加载方式。",
  "dsh-version": "请在 package.json 的 engines.dsh 中声明包含当前 DSH 的兼容版本范围。",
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
    h("dd", null, formatPluginSize(row.size)),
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

function EditableAuthorForm({ api, remote, locale, records, onSubmitted, onAbandoned, onDenied, draftRecord, memory }) {
  useSyncExternalStore(listener => locale?.subscribe(listener) ?? (() => {}), () => locale?.getSnapshot().revision ?? 0);
  const displayName = row => (row?.displayTitle !== undefined && locale?.resolveText(row.displayTitle)) || row?.name || row?.label || "";
  const saved = memory.recordId === draftRecord?.id ? memory : {};
  const [chosen, choose] = useState(saved.chosen ?? null),
    [projects, list] = useState([]),
    [candidate, inspect] = useState(null);
  const [selectedProject, selectProject] = useState(null);
  const [diagnostic, setDiagnostic] = useState(null);
  const [name, setName] = useState(saved.name ?? draftRecord?.name ?? ""),
    [notes, setNotes] = useState(saved.notes ?? draftRecord?.notes ?? "");
  // Drafts from older clients have no marker; a name differing from their package default counts as an edit.
  const [nameEdited, editName] = useState(saved.nameEdited ?? (!!draftRecord || (!!saved.name && saved.name !== saved.chosen?.name)));
  const chosenName = displayName(chosen);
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
  const [error, setError] = useState(
      saved.attempt
        ? "上次投稿结果待确认，请重试。 " + saved.attempt.stage + " · 投稿编号 " + saved.attempt.operationId
        : "",
    ),
    [progress, step] = useState("");
  function report(text) {
    setError(text);
    setDiagnostic(null);
  }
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
    if (!pending) Object.assign(memory, { recordId: draftRecord?.id, name, nameEdited, notes, chosen, attempt: attempt.current });
  }, [memory, pending, draftRecord, name, nameEdited, notes, chosen, dialog]);
  useLayoutEffect(() => {
    if (chosen && !nameEdited && !attempt.current) setName(chosenName);
  }, [chosenName, nameEdited, chosen?.packageName, dialog]);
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
          setDiagnostic(describePluginDiagnostic(e) ?? null);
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
    selectProject(chosen?.projectId ?? null);
    void action(async (signal) => {
      const [rows, policy] = await Promise.all([remote("projects", {}, signal), remote("limits", {}, signal)]);
      signal.throwIfAborted();
      list(rows);
      setLimits(policy);
    });
  }
  async function resolveTarget(preview, signal) {
    try {
      const target = await api.target(preview.packageName, signal);
      signal.throwIfAborted();
      return { ...preview, displayTitle: preview.displayTitle ?? projects.find(row => row.id === preview.projectId)?.displayTitle ??
        (chosen?.projectId === preview.projectId ? chosen.displayTitle : undefined),
        resourceId: target.resourceId, highest: target.highest };
    } catch (error) {
      if (error?.status === 403) throw { code: "maintainer-required" };
      throw error;
    }
  }
  function checkProject(id) {
    selectProject(id);
    inspect(null);
    void action(signal => loadProject(id, signal));
  }
  async function loadProject(id, signal) {
    const next = await remote("preview", { projectId: id }, signal);
    signal.throwIfAborted();
    inspect(await resolveTarget(next, signal));
  }
  function recheckProject(id) {
    selectProject(id);
    inspect(null);
    void action(async signal => {
      if (attempt.current) {
        // Preserve the original upload credential until cancellation confirms closure or its existing receipt.
        const result = await attempt.current.cancel();
        signal.throwIfAborted();
        attempt.current = null;
        if (result?.submissionId) {
          complete(result.submissionId);
          return;
        }
      }
      show("picker");
      await loadProject(id, signal);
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
    if (namedPackage.current !== candidate.packageName) {
      editName(false);
      setName(displayName(candidate));
    } else if (!nameEdited) setName(displayName(candidate));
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
  const errorView = recheck => {
    if (!diagnostic) return error && h("p", { role: "alert" }, error);
    // Picker failures belong to the newly selected project, even when another plugin remains in the draft.
    const projectId = dialog === "picker" ? selectedProject : chosen?.projectId;
    const project = projects.find(row => row.id === projectId);
    const preview = [candidate, chosen].find(row => row && row.projectId === projectId);
    const packageName = preview?.packageName ?? (projectId?.startsWith("installed/") ? projectId.slice(10) : null);
    const context = [
      packageName && "插件包名：" + packageName,
      preview?.packageVersion && "已预览版本：" + preview.packageVersion,
      project && "项目：" + displayName(project),
      projectId && "项目标识：" + projectId,
      packageName && "请先找到 package.json 中 name 与上述包名一致的插件项目，再按下面的包内位置修复。",
      !packageName && projectId && "请先定位上述项目，并核对其 package.json 中的 name，再修复下面的问题。",
    ].filter(Boolean);
    const value = { ...diagnostic, copyText: [...context, "", diagnostic.copyText].join("\n") };
    return h(AuthorDiagnostic, { key: value.copyText, value, busy, recheck });
  };
  const recheckChosen = chosen ? () => recheckProject(chosen.projectId) : undefined;
  return h(
    "div",
    { className: "mp-author" },
    h(Notice, { title: "从自己的 DSH 提交原生插件" }, "构建由作者在工作台完成；提交后冻结内容，每个版本都需要平台管理员审核。"),
    h("h2", { className: "mp-section-title" }, "提交新版本"),
    h(
      "div",
      { className: "mp-card" },
      h(
        "div",
        { className: "mp-project" },
        h("span", { className: "mp-project-icon" }, h(ResourceIcon, { name: "layers", size: 28 })),
        h("div", { className: "mp-project-summary" },
          h("strong", null, shown ? displayName(shown) + " · 已构建项目" : "选择已构建的插件项目"),
          h("small", null, pending ? "当前版本待审核，可先撤回再修改。" : "选择工作台中的插件目录，预览实际发布文件")),
        h(Button, { onClick: openPicker }, chosen ? "查看 / 重新选择" : "选择项目"),
      ),
      chosen && h("div", { className: "mp-checks" }, ...["原生 bundle 声明", "运行依赖已随包", "不执行安装脚本"].map(text => h("span", { key: text }, "✓ ", text))),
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
            placeholder: "选择项目后填写插件名称",
            onChange: (e) => { editName(true); setName(e.target.value); },
          }),
        ),
        h("label", null, "包内版本", h("input", { readOnly: true, value: shown?.packageVersion ?? "", placeholder: "选择项目后自动读取" }),
          h("small", { className: "mp-help" }, "从所选项目的 package.json 读取")),
        h(
          "label",
          { className: "mp-wide" },
          "原生包名",
          h("input", { className: "mp-mono", readOnly: true, value: shown?.packageName ?? "", placeholder: "选择项目后自动读取" }),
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
          h("small", { className: "mp-help" }, "与待审版本一起冻结，最多 2,000 字符。"),
        ),
      ),
      !pending && textError && h("p", { role: "alert" }, textError),
      !newer && h("p", { role: "alert" }, "包版本必须高于已经发布的最高版本。"),
      h(
        "div",
        { className: "mp-foot" },
        h("small", null, pending ? "当前已有待审投稿，可先撤回再修改。" : "上传后平台重新检查实际包及其摘要。"),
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
          subtitle: "发布前检查实际文件，不在此执行构建脚本",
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
        limits &&
          h(
            "section", { className: "mp-limit-section", "aria-label": "投稿限制" },
            h("h3", null, "投稿限制"),
            h("dl", { className: "mp-limits" }, ...[
              ["压缩包", formatPluginSize(limits.compressedBytes)],
              ["解压后", formatPluginSize(limits.unpackedBytes)],
              ["单文件", formatPluginSize(limits.fileBytes)],
              ["文件数量", limits.files.toLocaleString("zh-CN") + " 个"],
            ].map(([label, value]) => h("div", { key: label }, h("dt", null, label), h("dd", null, value)))),
          ),
        h(
          "div",
          { className: "mp-projects" },
          projects.map((p) =>
            h(Button, { key: p.id, className: "mp-project-option", disabled: busy, onClick: () => checkProject(p.id) },
              h(ResourceIcon, { name: "layers", size: 22 }),
              h("span", null, h("strong", null, displayName(p)),
                h("small", null, p.id.startsWith("installed/") ? p.id.slice(10) + " · " + p.location : p.location))),
          ),
        ),
        busy && h("p", { role: "status" }, "正在检查项目…"),
        !busy && !projects.length && !error && h(Empty, { title: "工作台中没有可选项目", glyph: "▧" }, "先在工作台中准备并构建插件项目，再重新打开此窗口选择。"),
        candidate &&
          h(
            "section",
            null,
            h("h3", { className: "mp-section-title" }, "发布文件预览"),
            facts(candidate),
            h("p", { className: "mp-help" }, "未声明 DSH 兼容范围时，发布包默认使用当前工作台的 DSH 精确版本。"),
            h(
              "ul",
              { className: "mp-files" },
              candidate.files.map((f) =>
                h("li", { key: f.path }, h("code", null, f.path), h("small", null, formatPluginSize(f.size))),
              ),
            ),
            h("p", null, "✓ 原生 bundle 与兼容声明\n✓ 运行依赖已随包\n✓ 无需执行安装脚本"),
          ),
        errorView(selectedProject ? () => checkProject(selectedProject) : undefined),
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
        errorView(recheckChosen),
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
        errorView(recheckChosen),
      ),
  );
}
