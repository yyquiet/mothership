import { comparePluginVersions } from "@mothership/plugins/version";
import { publicCompositionIssues } from "@mothership/plugins/diagnostics";
import { previewSourceProjects } from "./author-provenance.mjs";
import { readAuthorSources } from "./author-sources.mjs";
import { missingAuthorSources } from "./author-info.mjs";
import { pluginReason } from "./failures.mjs";

export function versionNotice(preview) {
  if (!preview?.highest) return;
  const order = comparePluginVersions(preview.packageVersion, preview.highest);
  if (order < 0) return "submissionOlder";
  const prior = preview.current?.definition;
  if (order > 0) return prior?.sha256 === preview.sha256 ? "submissionDuplicateDigest" : undefined;
  if (!prior?.sha256 || prior.packageVersion !== preview.packageVersion) return "submissionNoHash";
  return prior.sha256 === preview.sha256 ? "submissionSame" : "submissionDifferent";
}

function selections(memory) {
  return Object.entries(memory.selection ?? {}).map(([projectId, entryIds]) => ({ projectId, entryIds }));
}

/** Only public form fields cross the draft boundary. Never include the upload attempt or Git credentials. */
export function draftFields(m) {
  const p = m.chosen;
  return {
    step: m.step ?? 1,
    name: m.name ?? "",
    notes: m.notes ?? "",
    mode: m.mode ?? "compose",
    targetPackage: m.target?.new ? "" : m.target?.packageName,
    packageName: p?.packageName ?? m.packageName ?? "",
    packageVersion: p?.packageVersion ?? m.version ?? "",
    highest: p?.highest ?? m.target?.highest,
    projectId: m.existing || undefined,
    sources: selections(m),
    changes: m.changes,
    issues: m.issues ?? [],
    sha256: p?.sha256,
    manual: m.manual ?? [],
    pendingId: m.target?.pendingId,
    components: p?.components?.items.map((item) => item.name),
    notice: versionNotice(p),
  };
}

/** Restore only author inputs. Preview, Git data and submission eligibility must come from fresh reads. */
export async function restoreSubmission(fields, context) {
  if (!fields?.step) return { open: true };
  const { step, name, notes, changes, packageName, packageVersion, projectId, sources, manual, targetPackage } = fields;
  const target = targetPackage === "" ? { new: true } : targetPackage ? { packageName: targetPackage } : undefined;
  const memory = {
    open: true, step, name, notes, changes, packageName, version: packageVersion, manual, target,
    mode: fields.mode === "existing" ? "existing" : "compose",
    existing: projectId, selection: Object.fromEntries((sources ?? []).map(row => [row.projectId, row.entryIds])),
    reviewedPackageName: fields.mode === "existing" && fields.sha256 ? packageName : undefined,
  };
  if (step === 1) return memory;
  const { memory: next } = await prepareSubmission(memory, { action: "restore", args: {} }, context);
  if (fields.sha256 !== next.chosen?.sha256) delete next.changes;
  return next;
}

export function preparedStatus(m) {
  if (m.target?.pendingId) return "pending";
  if (m.issues?.length) return "blocked";
  const notice = versionNotice(m.chosen);
  if (notice) return notice === "submissionSame" ? "unchanged" : "version-required";
  return m.chosen && m.name?.trim() && m.notes?.trim() ? "ready" : "needs-input";
}

/** Build a candidate in isolation. The caller compares the author revision again before installing it. */
export async function prepareSubmission(previous, { action, args }, { api, remote, records, signal }) {
  const m = { open: true, step: 1, ...previous };
  const result = (status = preparedStatus(m)) => {
    // Match manual rechecks. The summary describes the reviewed bytes, while notes belong to the author.
    if (previous.chosen && previous.chosen.sha256 !== m.chosen?.sha256) delete m.changes;
    return { memory: m, status };
  };
  if (action === "open" && previous.open && (previous.target || previous.existing || previous.manual?.length)) return result();
  delete m.failure;
  const protect = (key) => m.manual?.includes(key);
  const replacing = args.replaceField;
  if (replacing && (!["name", "notes", "changes", "packageVersion"].includes(replacing) || args[replacing] === undefined))
    return result("needs-input");
  const existing = m.existing || Object.keys(m.selection ?? {}).length;
  if (!replacing && protect("mode") && ((args.projectId && m.mode !== "existing") || (args.sources && m.mode !== "compose")))
    return result("needs-input");
  if (
    !replacing &&
    ((args.projectId && ((existing && args.projectId !== m.existing) || (protect("projectId") && !m.existing))) ||
      (args.sources && (existing || protect("sources")) && JSON.stringify(args.sources) !== JSON.stringify(selections(m))) ||
      (args.packageName && m.packageName && args.packageName !== m.packageName))
  )
    return result("needs-input");
  for (const key of ["name", "notes", "changes"]) {
    if (args[key] && (replacing ? key === replacing : !m[key] && !protect(key))) m[key] = args[key];
  }
  if (replacing && replacing !== "packageVersion") return result();
  if (args.projectId && !replacing) {
    m.existing = args.projectId;
    m.mode = "existing";
  }
  if (args.sources && !replacing) {
    m.mode = "compose";
    m.selection = Object.fromEntries(args.sources.map((row) => [row.projectId, row.entryIds]));
  }
  if (m.mode === "compose") {
    if (!m.packageName && !protect("packageName") && !replacing) m.packageName = args.packageName;
    if (args.packageVersion && (replacing === "packageVersion" || (!m.version && !protect("packageVersion")))) {
      m.version = args.packageVersion;
      m.chosen = null;
    }
  } else if (args.packageVersion) return result("needs-input");
  if (action === "update" && m.chosen) return result();
  const compose = m.mode === "compose";
  const ids = compose ? Object.keys(m.selection ?? {}) : m.existing ? [m.existing] : [];
  if (action === "restore" && !ids.length) m.step = 2;
  if (!ids.length) return result("needs-input");
  m.step = 2;
  m.chosen = null;
  m.sourceCode = [];
  m.issues = [];
  const rows = ids.map((id) => m.projects?.find((p) => p.id === id) ?? { id, label: id });
  m.projects = [...new Map([...(m.projects ?? []), ...rows].map((row) => [row.id, row])).values()];
  const installedIds = ids.filter((id) => id.startsWith("installed/"));
  const directoryIds = ids.filter((id) => !installedIds.includes(id));
  m.discovery = { ...m.discovery, view: directoryIds.length ? "directory" : "installed", installedIds, directoryIds };
  try {
    if (compose) {
      Object.assign(m, await readAuthorSources(rows, (projectId, s) => remote("source", { projectId }, s), signal, m.sources));
      if (m.issues.length) return result();
      if (!m.version || !m.packageName || missingAuthorSources(m.selection, m.sources).length) return result("needs-input");
    }
    if (action === "restore" && previous.step === 2) return result();
    const preview = await (compose
      ? remote(
          "compose",
          { composition: { target: { packageName: m.packageName, packageVersion: m.version }, sources: selections(m) } },
          signal,
        )
      : remote("preview", { projectId: m.existing }, signal));
    if (
      (m.reviewedPackageName && m.reviewedPackageName !== preview.packageName) ||
      (m.target?.packageName && m.target.packageName !== preview.packageName) ||
      (args.packageName && args.packageName !== preview.packageName)
    )
      throw { code: "package-target-mismatch" };
    const target = await api.target(preview.packageName, signal);
    if (m.target?.new && target.resourceId) throw { code: "existing-target-required" };
    const history = records.filter((r) => r.packageName === preview.packageName);
    const pendingId = history.find((r) => r.status === "pending")?.id;
    const name = target.current?.name || history[0]?.name || preview.name || preview.packageName;
    m.target = {
      ...target,
      ...(target.resourceId || history.length ? { packageName: preview.packageName, recordId: history[0]?.id } : { new: true }),
      name,
      definition: target.current?.definition,
      pendingId,
    };
    if (!target.resourceId && ["withdrawn", "rejected"].includes(history[0]?.status) && !m.notes && !protect("notes"))
      m.notes = history[0].notes;
    if (!protect("name") && (!m.name || (!previous.target && target.current?.name))) m.name = name;
    if (!compose) m.reviewedPackageName = preview.packageName;
    m.packageName = preview.packageName;
    m.chosen = { ...preview, ...target };
    m.step = 3;
    try {
      m.sourceCode = await remote("provenance", { sources: previewSourceProjects(m.chosen) }, signal);
    } catch (error) {
      if ([401, 403].includes(error?.status)) throw error;
    }
    signal.throwIfAborted();
  } catch (error) {
    signal.throwIfAborted();
    if ([401, 403].includes(error?.status)) throw error;
    const code = pluginReason(error.code) ?? "operation-failed";
    m.issues = publicCompositionIssues(
      error.issues?.length
        ? error.issues
        : [
            {
              scope: compose ? "bundle" : "source",
              projectId: m.existing,
              code,
              diagnostic: error.diagnostic,
              location: error.location,
            },
          ],
    );
    m.failure = code;
    return result("blocked");
  }
  return result();
}
