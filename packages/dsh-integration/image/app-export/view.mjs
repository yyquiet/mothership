import { createElement as h, useState, useEffect, useRef, useSyncExternalStore } from "react";
import valid from "semver/functions/valid";
import { msg, displayLocale, subscribeLocale } from "../locale.mjs";
import { Button, Empty, Notice, pluginDate } from "../plugins/view.mjs";
import { formatPluginSize } from "../plugins/format.mjs";
import { ExportFailure } from "./feedback.mjs";
import { exportStyles } from "./styles.mjs";

const statuses = {
  building: "exportBuilding",
  uploading: "exportUploading",
  verifying: "exportVerifying",
  ready: "exportReady",
  failed: "failed",
  cancelled: "exportCancelled",
  deleting: "exportExpired",
};
const unavailableReasons = {
  outsideProfile: "exportBlockOutsideProfile",
  readOnly: "exportBlockReadOnly",
  invalidName: "exportBlockInvalidName",
  invalidVersion: "exportBlockInvalidVersion",
  missingSource: "exportBlockMissingSource",
  loadFailed: "exportBlockLoadFailed",
  managedMismatch: "exportBlockManagedMismatch",
  transition: "exportBlockTransition",
  denied: "exportBlockDenied",
  verificationFailed: "exportBlockVerificationFailed",
};
const running = (job) => ["building", "uploading", "verifying"].includes(job.status);
const sourceLabel = (source) =>
  source === "local"
    ? msg("exportLocal")
    : source === "enterprise"
      ? msg("exportEnterprise")
      : source === "npm"
        ? "npm"
        : source === "git"
          ? "Git"
          : msg("statusUnknown");
const checkbox = (checked, onChange, disabled, children) =>
  h(
    "label",
    { className: "mp-check-row" },
    h("input", { type: "checkbox", checked, onChange: (event) => onChange(event.target.checked), disabled }),
    children,
  );

function Configure({ form, setForm, projects, selected, setSelected, limit, busy, checking, preview, refresh }) {
  const field = (key, label, maxLength) =>
    h(
      "label",
      { className: "mp-field" },
      msg(label),
      h(key === "description" ? "textarea" : "input", {
        value: form[key],
        disabled: busy,
        maxLength,
        required: key !== "description",
        onChange: (event) => setForm({ ...form, [key]: event.target.value }),
      }),
    );
  const invalid = !/^\d/.test(form.version) || !valid(form.version) || form.version !== form.version.trim();
  return h(
    "div",
    { className: "me-panel" },
    h("h3", null, msg("exportConfigure")),
    h("div", { className: "me-fields" }, field("name", "exportName", 120), field("version", "exportVersion", 256)),
    h("small", null, msg(invalid ? "exportValidation" : "exportNameHint")),
    field("description", "exportDescription", 2000),
    h(
      "div",
      { className: "me-line" },
      h("strong", null, msg("exportBundles")),
      h(Button, { link: true, disabled: busy, onClick: refresh }, msg("refresh")),
    ),
    projects?.length
      ? h(
          "div",
          null,
          projects.map((row) =>
            h(
              "div",
              { key: row.name, className: "me-item" },
              checkbox(
                selected.includes(row.name),
                (checked) => setSelected(checked ? [...selected, row.name] : selected.filter((n) => n !== row.name)),
                busy || row.unavailable,
                h(
                  "span",
                  null,
                  h("strong", null, row.name),
                  row.version && " · " + row.version,
                  h(
                    "span",
                    { className: "mp-meta" },
                    sourceLabel(row.source),
                    " · ",
                    msg(row.enabled ? "enabled" : "disabled"),
                    row.unavailable && " · " + msg("exportBlocked"),
                  ),
                  row.unavailable &&
                    h(
                      "small",
                      { className: "me-reason" },
                      msg(
                        Object.hasOwn(unavailableReasons, row.reason)
                          ? unavailableReasons[row.reason]
                          : "exportUnavailable",
                      ),
                    ),
                ),
              ),
            ),
          ),
        )
      : h(Empty, { title: msg(projects ? "exportNoBundles" : "loading") }),
    h(
      "div",
      { className: "me-line" },
      h("span", null, msg("exportCount", { count: selected.length, limit })),
      h(
        Button,
        {
          primary: true,
          onClick: preview,
          disabled: busy || invalid || !form.name.trim() || !selected.length || selected.length > limit,
        },
        msg(checking ? "checking" : "exportPreview"),
      ),
    ),
  );
}

function Review({ snapshot, busy, back, generate }) {
  const { input, notes, brand, fallback, estimatedSize } = snapshot;
  const [confirmed, setConfirmed] = useState(false);
  const enterprise = input.plugins.some((p) => p.source === "enterprise");
  return h(
    "div",
    { className: "me-panel" },
    h("h3", null, msg("exportReview")),
    h(
      "div",
      null,
      h("strong", null, input.name),
      " · ",
      input.version,
      input.description && h("p", null, input.description),
    ),
    h(
      "div",
      null,
      msg("exportRuntime"),
      " · DSH ",
      input.dshVersion,
      " · Node.js ",
      input.nodeVersion,
      " · pnpm ",
      input.pnpmVersion,
    ),
    h(
      "div",
      null,
      msg("exportAppearance", { brand: brand.name }),
      fallback && h("p", { role: "alert" }, msg("exportFallback")),
    ),
    h(
      "ol",
      null,
      input.plugins.map((p, i) =>
        h(
          "li",
          { key: p.name },
          h("strong", null, p.name),
          " · ",
          p.version,
          " · ",
          sourceLabel(p.source),
          " · ",
          formatPluginSize(p.size),
          !notes[i].enabled && h("span", { className: "mp-tag" }, msg("disabled")),
          h("small", { className: "mp-hash" }, "SHA-256 · ", p.sha256),
          !!notes[i].dependencies?.length &&
            h(
              "p",
              null,
              msg("exportDependencies"),
              " ",
              notes[i].dependencies.map((d) => d.kind + "@" + d.versionId).join(", "),
            ),
        ),
      ),
    ),
    h("small", null, msg("exportEstimate", { size: formatPluginSize(estimatedSize) })),
    h(Notice, { title: msg("exportDefaults") }, h("p", null, msg("exportBoundary"))),
    enterprise && checkbox(confirmed, setConfirmed, busy, msg("exportRights")),
    snapshot.uncertain && h("p", { role: "status" }, msg("exportUncertain")),
    h(
      "div",
      { className: "me-footer" },
      h(Button, { disabled: busy, onClick: back }, msg("back")),
      h(
        Button,
        {
          disabled: busy || (enterprise && !confirmed),
          primary: true,
          onClick: () => generate(enterprise && confirmed),
        },
        msg(busy ? "exportBuilding" : snapshot.retry ? "retry" : "exportGenerate"),
      ),
    ),
  );
}

function Recent({ data, progress, refresh, more, retry, cancel, busy, api }) {
  const [now, setTime] = useState(Date.now);
  useEffect(() => {
    const id = setInterval(() => setTime(Date.now()), 15000);
    return () => clearInterval(id);
  }, []);
  return h(
    "div",
    { className: "me-panel" },
    h(
      "div",
      { className: "me-line" },
      h("h3", null, msg("exportRecent")),
      h(Button, { link: true, onClick: refresh, disabled: busy }, msg("refresh")),
    ),
    !data.items.length && h("small", null, msg("exportEmpty")),
    data.items.map((job) => {
      const minutes = Math.ceil((Date.parse(job.expiresAt) - Math.max(now, Date.now())) / 60000);
      const ready = job.status === "ready" && minutes > 0;
      const expired = job.status === "ready" && !ready;
      const status = expired
        ? "exportExpired"
        : Object.hasOwn(statuses, job.status)
          ? statuses[job.status]
          : "statusUnknown";
      return h(
        "div",
        { key: job.id, className: "me-item" },
        h(
          "div",
          { className: "me-info" },
          h("strong", null, job.name),
          " · ",
          job.version,
          h(
            "div",
            { className: "mp-meta", role: "status" },
            msg(status),
            " · ",
            pluginDate(job.createdAt, true),
            job.size > 0 && " · " + formatPluginSize(job.size),
            ready && " · " + msg("exportExpiry", { minutes }),
            running(job) &&
              progress?.id === job.id &&
              progress.size > 0 &&
              h("progress", { value: progress.uploaded, max: progress.size, "aria-label": msg("exportUploading") }),
          ),
          ready && h("small", { className: "mp-hash" }, "SHA-256 · ", job.sha256),
          job.status === "failed" &&
            h(ExportFailure, {
              error: { code: job.errorCode, requestId: job.requestId, params: job.errorParams },
              limits: data.limits,
            }),
        ),
        ready &&
          h(
            "a",
            { className: "me-download", download: true, href: api.download(job.id), referrerPolicy: "no-referrer" },
            msg("exportDownload"),
          ),
        running(job) && h(Button, { disabled: busy, onClick: () => cancel(job.id) }, msg("cancel")),
        data.enabled &&
          (expired || ["failed", "cancelled", "deleting"].includes(job.status)) &&
          h(Button, { disabled: busy, onClick: () => retry(job) }, msg("retry")),
      );
    }),
    data.items.length < data.total && h(Button, { onClick: more, disabled: busy }, msg("exportLoadMore")),
    data.items.some((job) => job.status === "ready") && h("small", null, msg("exportVerify")),
  );
}

/** Locale changes only invalidate rendered text. No writes in effects, including reconnection and language changes. */
export function ExportPage({ api }) {
  useSyncExternalStore(subscribeLocale, displayLocale);
  const [data, setData] = useState(),
    [projects, setProjects] = useState(),
    [selected, setSelected] = useState([]);
  const [form, setForm] = useState({ name: "", version: "1.0.0", description: "" });
  const [snapshot, setSnapshot] = useState(),
    [progress, setProgress] = useState(),
    [error, setError] = useState();
  const [busy, setBusy] = useState(false),
    [retryJob, setRetryJob] = useState();
  const action = useRef(false),
    inventory = useRef(0),
    pending = useRef(),
    mounted = useRef(false),
    page = useRef();
  const release = async (previewId) => api.host("release", { previewId }).catch(() => {});
  async function run(callback) {
    if (action.current) return;
    action.current = true;
    setBusy(true);
    setError(null);
    try {
      await callback();
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
      action.current = false;
    }
  }
  const projectsFor = async (signal, names) => {
    const request = ++inventory.current;
    const rows = await api.host("projects", {}, signal);
    if (request !== inventory.current) return;
    if (!Array.isArray(rows)) throw { invalid: true };
    setProjects(rows);
    setSelected(
      rows.filter((row) => !row.unavailable && (names ? names.includes(row.name) : row.enabled)).map((row) => row.name),
    );
  };
  async function load(signal) {
    const next = await api.list(signal);
    setData(next);
    if (next.enabled) await projectsFor(signal);
  }
  useEffect(() => {
    mounted.current = true;
    const controller = new AbortController();
    void load(controller.signal).catch((e) => {
      if (!controller.signal.aborted) setError(e);
    });
    return () => {
      controller.abort();
      mounted.current = false;
      if (pending.current) void release(pending.current.previewId);
    };
  }, [api]);
  const active = data?.items.find(running)?.id;
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer;
    const poll = async () => {
      try {
        const next = await api.list(signal);
        // Preserve an expanded history when polling updates the active job on the first page.
        setData((current) => {
          if (current.items.length <= next.items.length) return next;
          const rows = new Map([...next.items, ...current.items.slice(next.items.length)].map((job) => [job.id, job]));
          return { ...next, items: [...rows.values()].slice(0, next.total ?? rows.size) };
        });
        const result = await api.host("progress", { id: active }, signal);
        if (!signal.aborted) setProgress({ ...result, id: active });
      } catch (failure) {
        if (!signal.aborted) setError(failure);
      } finally {
        if (!signal.aborted) timer = setTimeout(poll, 2500);
      }
    };
    timer = setTimeout(poll, 1200);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [api, active]);
  const preview = () =>
    run(async () => {
      const result = await api.host("preview", { ...form, selected });
      if (!mounted.current) return release(result.previewId);
      pending.current = result;
      setSnapshot(result);
    });
  const back = async () => {
    if (pending.current) await release(pending.current.previewId);
    pending.current = undefined;
    setSnapshot(undefined);
  };
  const generate = (confirmedEnterprise) =>
    run(async () => {
      const { input, previewId } = snapshot;
      // The Host must be waiting before confirmation can commit. Only unconfirmed previews belong to the UI.
      pending.current = undefined;
      try {
        await api.host("prepare", { previewId });
      } catch (failure) {
        if (failure.code === "APP_EXPORT_SOURCE_CHANGED") {
          setSnapshot(undefined);
          // An earlier confirmation may have completed and consumed the preview while its reply was lost.
          if (snapshot.uncertain && mounted.current)
            await api
              .list(AbortSignal.timeout(5000))
              .then(setData)
              .catch(() => {});
        } else {
          if (!snapshot.uncertain) pending.current = snapshot;
          setSnapshot({ ...snapshot, retry: true });
        }
        throw failure;
      }
      try {
        const { job } = await api.create({ input, previewId, confirmedEnterprise });
        if (["ready", "failed", "cancelled", "deleting"].includes(job.status)) await release(previewId);
        setSnapshot(undefined);
        setRetryJob(undefined);
        setData((current) => ({ ...current, items: [job, ...current.items.filter((row) => row.id !== job.id)] }));
      } catch (failure) {
        // A lost response may already have committed. Even a later denial cannot disprove that first write.
        const rejected =
          !snapshot.uncertain &&
          failure.code &&
          failure.status >= 400 &&
          failure.status < 500 &&
          failure.status !== 408;
        if (rejected) {
          await api.host("unprepare", { previewId }).catch(() => {});
          pending.current = snapshot;
        }
        setSnapshot({ ...snapshot, retry: true, uncertain: !rejected });
        throw failure;
      }
    });
  const more = () =>
    run(async () => {
      const next = await api.list(undefined, data.items.length);
      setData((current) => {
        const rows = new Map([...current.items, ...next.items].map((job) => [job.id, job]));
        const items = [...rows.values()];
        return { ...next, items, total: items.length > current.items.length ? next.total : items.length };
      });
    });
  const cancel = (id) =>
    run(async () => {
      await api.cancel(id);
      await api.host("cancel", { id }).catch(() => {});
      setData(await api.list());
    });
  const retry = (job) =>
    run(async () => {
      await back();
      await projectsFor(undefined, job.pluginNames ?? []);
      setForm({ name: job.name, version: job.version, description: job.description ?? "" });
      setRetryJob(job);
      page.current?.scrollIntoView({ block: "start" });
    });
  const missing = retryJob?.pluginNames?.filter((name) => !projects.some((p) => p.name === name && !p.unavailable));
  return h(
    "section",
    { className: "ms-plugin-market ms-export", ref: page },
    h("style", null, exportStyles),
    h("h2", null, msg("exportApplication")),
    retryJob &&
      !snapshot &&
      h("small", { role: "status" }, msg(retryJob.pluginNames?.length ? "exportRetryHint" : "exportLegacySelection")),
    !!missing?.length &&
      !snapshot &&
      h("div", { role: "alert", className: "mp-diagnostic" }, msg("exportMissingPlugins"), " ", missing.join(", ")),
    !data && !error && h("div", { role: "status" }, msg("loading")),
    data &&
      (!data.enabled
        ? h(Notice, { title: msg("exportDisabled") })
        : snapshot
          ? h(Review, { snapshot, back: () => run(back), busy, generate })
          : h(Configure, {
              form,
              setForm,
              projects,
              selected,
              setSelected,
              limit: data.limits.maxBundles,
              busy: busy || !!active,
              checking: busy,
              preview,
              refresh: () => run(() => projectsFor(undefined, projects ? selected : undefined)),
            })),
    error && h(ExportFailure, { error, limits: data?.limits }),
    error && (!data || !projects) && h(Button, { onClick: () => run(load), disabled: busy }, msg("retry")),
    data &&
      h(Recent, {
        data,
        progress,
        refresh: () => run(async () => setData(await api.list())),
        more,
        retry,
        cancel,
        busy,
        api,
      }),
  );
}
