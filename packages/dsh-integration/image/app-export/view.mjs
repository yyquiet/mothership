import { createElement as h, useState, useEffect, useRef, useSyncExternalStore } from "react";
import { Configure, Review, digest, icon } from "./contents.mjs";
import { msg, displayLocale, subscribeLocale } from "../locale.mjs";
import { Button, Dialog, Empty, Notice, pluginDate } from "../plugins/view.mjs";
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
const running = (job) => ["building", "uploading", "verifying"].includes(job.status);
function Recent({ data, progress, refresh, more, retry, cancel, busy, api, close, error }) {
  const [now, setTime] = useState(Date.now);
  useEffect(() => {
    const id = setInterval(() => setTime(Date.now()), 15000);
    return () => clearInterval(id);
  }, []);
  return h(
    Dialog,
    {
      title: msg("exportRecent"),
      className: "me-recent",
      confirm: true,
      busy,
      close,
      footer: h(
        "div",
        { className: "me-line" },
        h(
          "small",
          { className: "me-info" },
          data.items.some((job) => job.status === "ready") ? msg("exportVerify") : msg("exportRetention"),
        ),
        h(Button, { link: true, onClick: refresh, disabled: busy }, icon("refresh"), msg("refresh")),
      ),
    },
    error && h(ExportFailure, { error, limits: data.limits }),
    !data.items.length && h(Empty, { title: msg("exportEmpty") }),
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
            h(
              "span",
              { className: "mp-tag" + (ready ? " me-ready" : job.status === "failed" ? " me-failed" : "") },
              msg(status),
            ),
            " ",
            pluginDate(job.createdAt, true),
            job.size > 0 && " · " + formatPluginSize(job.size),
            ready && " · " + msg("exportExpiry", { minutes }),
            running(job) &&
              progress?.id === job.id &&
              progress.size > 0 &&
              h("progress", { value: progress.uploaded, max: progress.size, "aria-label": msg("exportUploading") }),
          ),
          ready && digest(job.sha256),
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
            icon("download"),
            msg("exportDownload"),
          ),
        running(job) && h(Button, { disabled: busy, onClick: () => cancel(job.id) }, msg("cancel")),
        data.enabled &&
          (expired || ["failed", "cancelled", "deleting"].includes(job.status)) &&
          h(Button, { disabled: busy, onClick: () => retry(job) }, msg("retry")),
      );
    }),
    data.items.length < data.total && h(Button, { onClick: more, disabled: busy }, msg("exportLoadMore")),
  );
}

/** Locale changes only invalidate rendered text. No writes in effects, including reconnection and language changes. */
export function ExportPage({ api }) {
  useSyncExternalStore(subscribeLocale, displayLocale);
  const [data, setData] = useState(),
    [projects, setProjects] = useState(),
    [selected, setSelected] = useState([]);
  const [recent, setRecent] = useState(false),
    [query, setQuery] = useState("");
  const [form, setForm] = useState({ name: "", version: "1.0.0", description: "" });
  const [snapshot, setSnapshot] = useState(),
    [progress, setProgress] = useState(),
    [error, setError] = useState(),
    [recentError, setRecentError] = useState(),
    [pollError, setPollError] = useState();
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
    // An action owns the surface where it started, even if it opens a different one.
    const report = recent ? setRecentError : setError;
    report(null);
    try {
      await callback();
    } catch (failure) {
      report(failure);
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
  const activeJob = data?.items.find(running);
  const active = activeJob?.id;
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
        if (!signal.aborted) {
          setProgress({ ...result, id: active });
          setPollError(null);
        }
      } catch (failure) {
        if (!signal.aborted) setPollError({ id: active, failure });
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
  useEffect(() => {
    if (!recent && (snapshot || error || retryJob)) page.current?.scrollIntoView({ block: "start" });
  }, [snapshot, error, retryJob, recent]);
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
              .then((next) => {
                setData(next);
                setRecent(true);
              })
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
        setRecent(true);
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
      setError(null);
      setRetryJob(job);
      setQuery("");
      setRecent(false);
    });
  const missing = retryJob?.pluginNames?.filter((name) => !projects.some((p) => p.name === name && !p.unavailable));
  return h(
    "section",
    { className: "ms-plugin-market ms-export", ref: page },
    h("style", null, exportStyles),
    h(
      "div",
      { className: "me-heading" },
      h(
        "div",
        null,
        h("h2", null, msg(snapshot ? "exportReview" : "exportApplication")),
        h("p", null, msg(snapshot ? "exportReviewHint" : "exportIntro")),
      ),
      data &&
        h(
          Button,
          { className: "me-history", disabled: busy, "aria-haspopup": "dialog", onClick: () => setRecent(true) },
          icon("history", 17),
          msg("exportRecent"),
          active && h("span", { className: "me-active" }, msg(statuses[activeJob.status])),
        ),
    ),
    !recent && error && h(ExportFailure, { error, limits: data?.limits }),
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
              query,
              setQuery,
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

    error && (!data || !projects) && h(Button, { onClick: () => run(load), disabled: busy }, msg("retry")),
    recent &&
      data &&
      h(Recent, {
        error: recentError ?? (pollError?.id === active ? pollError?.failure : undefined),
        close: () => {
          setRecentError(null);
          setRecent(false);
        },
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
