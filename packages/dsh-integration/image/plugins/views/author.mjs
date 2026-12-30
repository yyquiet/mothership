import { pluginFeedback } from "../feedback.mjs";
import { msg } from "../../locale.mjs";
import { readAuthorSources } from "../author-sources.mjs";
import { authorTargetFields, missingAuthorSources } from "../author-info.mjs";
import { createElement as h, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { comparePluginVersions } from "@mothership/plugins/version";
import { Button, Dialog, Notice } from "../view.mjs";
import { createSubmissionAttempt, settleHiddenAuthorAttempt } from "../author-attempt.mjs";
import { versionNotice } from "../submission-prepare.mjs";
import { AuthorIssues, authorIssueDescription } from "./author-issues.mjs";
import { AuthorHistory, AuthorIdentity, AuthorPreparation, AuthorReview, AuthorSteps, componentCount } from "./author-steps.mjs";
import { AuthorCheckResults } from "./author-checks.mjs";
import { AuthorDirectoryPicker } from "./author-directory.mjs";
import { freezePreviewSources, previewSourceProjects } from "../author-provenance.mjs";
import { normalizePluginSourceCode } from "@mothership/plugins/source-code";

/** A hidden write keeps its credential until the original receipt or confirmed abandonment is known. */
export function AuthorForm(props) {
  const [settling, setSettling] = useState(() => props.memory.settling);
  const denied = props.memory.denied;
  useLayoutEffect(() => {
    if (denied) {
      props.onDenied(denied);
      return;
    }
    if (!settling) return;
    let mounted = true;
    settling.then(receipt => { if (mounted) { if (receipt?.submissionId) props.onSubmitted(receipt.submissionId); else setSettling(null); } });
    return () => { mounted = false; };
  }, [settling, denied, props.onDenied, props.onSubmitted]);
  if (denied) return null;
  return settling ? h("p", { role: "status" }, msg("checkingPreviousSubmission")) : h(EditableAuthorForm, props);
}

function EditableAuthorForm({ api, remote, locale, records, onSubmitted, onAbandoned, onDenied, onViewSubmission, onResubmit, draftRecord, memory, sidebar }) {
  useSyncExternalStore(listener => locale?.subscribe(listener) ?? (() => {}), () => locale?.getSnapshot().revision ?? 0);
  const displayName = row => (row?.displayTitle !== undefined && locale?.resolveText(row.displayTitle)) || row?.name || row?.label || "";
  const saved = memory.recordId === draftRecord?.id ? memory : {};
  const [open, setOpen] = useState(!!saved.attempt || !!draftRecord || !!saved.open), [step, setStep] = useState(saved.step ?? 1);
  const [targets, setTargets] = useState(saved.attempt ? [] : saved.targets ?? null), [historyError, setHistoryError] = useState(false), [search, setSearch] = useState("");
  const [target, setTarget] = useState(saved.target ?? (draftRecord ? { ...draftRecord, recordId: draftRecord.id, highest: null, pendingId: null } : null));
  const [name, setName] = useState(saved.name ?? draftRecord?.name ?? ""), [notes, setNotes] = useState(saved.notes ?? draftRecord?.notes ?? "");
  const [mode, setMode] = useState(saved.mode ?? "compose"), [packageName, setPackageName] = useState(saved.packageName ?? draftRecord?.packageName ?? ""),
    [version, setVersion] = useState(saved.version ?? draftRecord?.packageVersion ?? "");
  const [sourceSearch, setSourceSearch] = useState("");
  const [discovery, setDiscovery] = useState(saved.discovery ?? { view: "installed", installedIds: [], directoryIds: [], directory: null, partial: false });
  const [pickerOpen, setPickerOpen] = useState(false);
  const [sourceCode, setSourceCode] = useState(saved.sourceCode ?? []), [gitBusy, setGitBusy] = useState(false), [gitError, setGitError] = useState(false);
  const [projects, setProjects] = useState(saved.projects ?? []), [sources, setSources] = useState(saved.sources ?? {}),
    [selection, setSelection] = useState(saved.selection ?? Object.fromEntries((draftRecord?.definition?.composition ?? []).map(row => [row.projectId, row.entryIds])));
  const [existing, setExisting] = useState(saved.existing ?? ""), [chosen, choose] = useState(saved.chosen ?? null), [limits, setLimits] = useState(saved.limits ?? null);
  const [registered, setRegistered] = useState(null), [switchTarget, askTarget] = useState(null);
  const [busy, working] = useState(false), [error, report] = useState(() => saved.failure ? () => pluginFeedback({code:saved.failure}, "operationIncompleteRecheckTheSource") : ""), [issues, setIssues] = useState(saved.issues ?? []),
    [dialog, show] = useState(saved.attempt ? saved.confirming ? "confirm" : "progress" : null), [progress, setProgress] = useState(null), [switchTo, askSwitch] = useState(null);
  const request = useRef(null), attempt = useRef(saved.attempt), gitRequest = useRef(null);
  const pending = records.find(row => row.status === "pending" && row.packageName === (target?.packageName ?? packageName));
  const highest = chosen?.highest ?? target?.highest;
  const newer = !chosen || (!versionNotice(chosen) && (!highest || comparePluginVersions(chosen.packageVersion, highest) > 0) && records.filter(row => row.status === "published" && row.packageName === chosen.packageName).every(row => comparePluginVersions(chosen.packageVersion, row.packageVersion) > 0));
  const textError = Array.from(name.trim()).length > 120 ? msg("pluginNameCannotExceed120Characters") : Array.from(notes.trim()).length > 2000 ? msg("releaseNotesCannotExceed2000Characters") : "";
  const dirty = !!(name || notes || chosen || Object.keys(selection).length);
  useLayoutEffect(() => { Object.assign(memory, { recordId: draftRecord?.id, open, step, target, name, notes, mode, packageName, version, projects, sources, selection, existing, chosen, discovery, sourceCode, attempt: attempt.current });
    if (sidebar) {
      Object.assign(memory, { issues, limits, targets, confirming:dialog==="confirm" });
      sidebar.busy = busy || !!dialog || pickerOpen || !!switchTarget || !!switchTo;
      sidebar.changed();
    }
  }, [issues, limits, targets, busy, pickerOpen, switchTarget, switchTo, open, step, target, name, notes, mode, packageName, version, projects, sources, selection, existing, chosen, discovery, sourceCode, dialog]);
  useLayoutEffect(() => () => { request.current?.abort(); request.current = null; gitRequest.current?.abort(); if (attempt.current && !sidebar?.reopening) void settleHiddenAuthorAttempt(memory, attempt.current); }, []);
  useLayoutEffect(() => {
    const guard = e => { if (dirty || busy) { e.preventDefault(); e.returnValue = ""; } };
    window.addEventListener("beforeunload", guard); return () => window.removeEventListener("beforeunload", guard);
  }, [dirty, busy]);
  async function action(fn) {
    if (request.current) return;
    const controller = new AbortController(); request.current = controller; working(true); report(""); setIssues([]);
    try { await fn(controller.signal); }
    catch (e) {
      if (!controller.signal.aborted) {
        if ([401, 403].includes(e?.status)) {
          // Unmount must neither reconcile a denied write nor abort its pending explanation.
          if (e.denial) request.current = null;
          attempt.current = null;
          for (const key of Object.keys(memory)) delete memory[key];
          onDenied(e);
        } else {
          const diagnosed = e?.diagnostic || e?.issues?.some(issue => issue.diagnostic);
          const failedAttempt = attempt.current;
          const fallback = fn === loadHistory ? "tryAgainToContinue"
            : e?.status === 422 ? "platformVerificationFailedNothingWasSubmittedFor"
            : diagnosed ? "checksFailedFixTheIssuesBelowAnd"
            : e?.status === 409 ? "versionConflictOrUnconfirmedActionCheckAgain"
            : e?.status === 410 ? "uploadIntentExpiredConfirmAgain"
            : failedAttempt ? "successUnconfirmedTryAgain" : "operationIncompleteRecheckTheSource";
          report(() => () => pluginFeedback(e, fallback, failedAttempt
            ? " " + failedAttempt.stage + msg("submissionID") + failedAttempt.operationId : null));
          setIssues(e?.issues?.length ? e.issues : e?.code ? [{ scope: "bundle", code: e.code, diagnostic: e.diagnostic, location: e.location }] : []);
          const missingIds = e?.issues?.filter(issue => issue.scope === "source" && issue.code === "unknown-project").map(issue => issue.projectId) ?? [];
          if (missingIds.length) setSources(previous => Object.fromEntries(Object.entries(previous).filter(([id]) => !missingIds.includes(id))));
        }
        if (attempt.current && [410, 422].includes(e?.status)) { attempt.current = null; await sidebar?.release(); show(null); setStep(3); }
      }
    } finally { if (request.current === controller) { request.current = null; working(false); } }
  }
  async function loadHistory(signal) {
    setHistoryError(false);
    try { const rows = await api.authorTargets(signal); signal.throwIfAborted(); setTargets(rows); }
    catch (e) { setHistoryError(true); throw e; }
  }
  useLayoutEffect(() => { if (!attempt.current && !targets) {
      if (sidebar) {
        const controller = new AbortController();
        loadHistory(controller.signal).catch(e => {
          if (!controller.signal.aborted && [401,403].includes(e?.status)) onDenied(e);
        });
        return () => controller.abort();
      }
      void action(loadHistory);
    } }, []);
  function selectTarget(row) {
    if (attempt.current) return;
    delete memory.reviewedPackageName;
    const fields = authorTargetFields(row, draftRecord);
    setTarget(row); setName(fields.name); setNotes(fields.notes);
    setPackageName(fields.packageName); setVersion(fields.version); setSelection(fields.selection);
    invalidate(); setExisting(""); setStep(1); setOpen(true);
  }
  async function readCandidates(rows, signal) {
    setProjects(previous => [...new Map([...previous, ...rows].map(row => [row.id, row])).values()]);
    if (mode === "existing") return;
    const result = await readAuthorSources(rows, (id, current) => remote("source", { projectId: id }, current), signal, sources);
    signal.throwIfAborted(); setSources(result.sources); setIssues(result.issues);
  }
  async function scan(signal) {
    const [result, policy] = await Promise.all([
      discovery.view === "directory" && discovery.directory ? remote("find-projects", { directoryId: discovery.directory.id }, signal) : remote("projects", {}, signal).then(projects => ({ projects })),
      remote("limits", {}, signal),
    ]);
    signal.throwIfAborted(); setLimits(policy);
    const key = discovery.view === "directory" ? "directoryIds" : "installedIds";
    setDiscovery(previous => ({ ...previous, [key]: result.projects.map(row => row.id), partial: !!result.partial }));
    await readCandidates(result.projects, signal);
  }
  function selectedDirectory(result, directory) {
    invalidate(); setDiscovery(previous => ({ ...previous, view: "directory", directory, directoryIds: result.projects.map(row => row.id), partial: !!result.partial }));
    void action(signal => readCandidates(result.projects, signal));
  }
  async function refreshGit(preview, oneSource) {
    gitRequest.current?.abort();
    const controller = new AbortController(); gitRequest.current = controller; setGitBusy(true); setGitError(false);
    const targets = oneSource ? [{ projectId: oneSource.projectId, packageName: oneSource.packageName }] : previewSourceProjects(preview);
    try {
      const rows = normalizePluginSourceCode(await remote("provenance", { sources: targets }, controller.signal));
      if (!controller.signal.aborted) setSourceCode(previous => oneSource ? [...previous.filter(row => row.projectId !== oneSource.projectId), ...rows] : rows);
    } catch (cause) {
      if (controller.signal.aborted) return;
      if ([401, 403].includes(cause?.status)) onDenied();
      else setGitError(true);
    }
    finally { if (gitRequest.current === controller) { gitRequest.current = null; setGitBusy(false); } }
  }
  async function readSource(id, signal) {
    choose(null);
    try {
      const source = await remote("source", { projectId: id }, signal);
      signal.throwIfAborted(); setSources(previous => ({ ...previous, [id]: source }));
    } catch (error) {
      throw { ...error, issues: [{ scope: "source", projectId: id, code: error.code, location: error.location, diagnostic: error.diagnostic }] };
    }
  }
  function prepare() { setStep(2); if (!projects.length) void action(scan); }
  const invalidate = () => { choose(null); setRegistered(null); report(""); setIssues([]); gitRequest.current?.abort(); gitRequest.current = null; setGitBusy(false); setGitError(false); setSourceCode([]); };
  function toggleSource(id, entry) {
    invalidate(); setSelection(previous => {
      const next = { ...previous }, info = sources[id];
      if (entry === undefined) { if (next[id]) delete next[id]; else next[id] = info.components.items.map(row => row.id); }
      else { const ids = new Set(next[id] ?? []); if (ids.has(entry)) ids.delete(entry); else ids.add(entry); if (ids.size) next[id] = [...ids]; else delete next[id]; }
      return next;
    });
  }
  const missing = missingAuthorSources(selection, sources);
  async function resolveTarget(preview, signal) {
    const expectedName = target?.packageName ?? (sidebar && memory.reviewedPackageName);
    if (expectedName && expectedName !== preview.packageName) {
      invalidate();
      setStep(2);
      throw { status: 409, code: "package-target-mismatch" };
    }
    let current;
    try { current = await api.target(preview.packageName, signal); }
    catch (error) {
      if (error?.status === 403 && error.code === "maintainer-required")
        throw { code: error.code, wireCode: error.wireCode, requestId: error.requestId };
      throw error;
    }
    signal.throwIfAborted();
    if (target?.new && current.resourceId) {
      setRegistered({ ...current, packageName: preview.packageName });
      throw { code: "existing-target-required" };
    }
    if (sidebar && mode === "existing") memory.reviewedPackageName = preview.packageName;
    return { ...preview, displayTitle: preview.displayTitle ?? projects.find(row => row.id === preview.projectId)?.displayTitle, ...current };
  }
  function checkBundle() {
    void action(async signal => {
      if (attempt.current) {
        const result = await attempt.current.cancel(); signal.throwIfAborted(); attempt.current = null;
        if (result?.submissionId) { complete(result.submissionId); return; }
      }
      invalidate();
      const next = await (mode === "compose" ? remote("compose", { composition: { target: { packageName, packageVersion: version }, sources: Object.entries(selection).map(([projectId, entryIds]) => ({ projectId, entryIds })) } }, signal) : remote("preview", { projectId: existing }, signal)).catch(error => {
        if (mode === "existing") throw { ...error, issues: [{ scope: "source", projectId: existing, code: error.code, location: error.location, diagnostic: error.diagnostic, packageName: sources[existing]?.packageName ?? projects.find(row => row.id === existing)?.packageName ?? (existing.startsWith("installed/") ? existing.slice(10) : undefined) }] };
        throw error;
      });
      const resolved = await resolveTarget(next, signal); choose(resolved); setName(current => current || (memory.manual?.includes("name") ? "" : displayName(next))); setStep(3); void refreshGit(resolved);
    });
  }
  function complete(id) { for (const key of Object.keys(memory)) delete memory[key]; onSubmitted(id); }
  function confirm() {
    gitRequest.current?.abort(); gitRequest.current = null; setGitBusy(false);
    attempt.current = createSubmissionAttempt({ api, remote, preview: chosen, fields: { name: name.trim(), notes: notes.trim(), resourceId: chosen.resourceId ?? null, sourceCode: freezePreviewSources(chosen, sourceCode) } }); show("confirm");
  }
  function submit() {
    show("progress"); void action(async signal => {
      try { await sidebar?.freeze(); }
      catch (error) {
        attempt.current = null;
        show(null);
        throw error;
      }
      const result = await attempt.current.run(signal, (_, key) => { if (!signal.aborted) setProgress(key); });
      signal.throwIfAborted(); attempt.current = null;
      if (result.changed) { await sidebar?.release(); show(null);
        if (sidebar) { invalidate(); setStep(2); }
        const checked = sidebar ? await (chosen.compositionInput ? remote("compose",{composition:chosen.compositionInput},signal) : remote("preview",{projectId:chosen.projectId},signal)) : result.changed;
        const next = await resolveTarget(checked, signal); choose(next); setSourceCode([]); void refreshGit(next); show(null); setStep(3); report(() => () => msg("sourceFilesChangedReviewTheUpdatedPreview")); return; }
      complete(result.submissionId);
    });
  }
  async function abandon() {
    await action(async signal => {
      const result = await attempt.current?.cancel(); signal.throwIfAborted(); attempt.current = null;
      if (result?.submissionId) complete(result.submissionId); else { show(null); setOpen(false); onAbandoned(); }
    });
  }
  function changeMode(next) { delete memory.reviewedPackageName; setMode(next); setSelection({}); setExisting(""); invalidate(); askSwitch(null); }
  const issueView = () => h("div", null, error && h("div", { role: "alert", className: "mp-error-text" }, error()), h(AuthorIssues, { issues, busy, context: { name, packageName: chosen?.packageName ?? packageName, packageVersion: chosen?.packageVersion ?? version, sources }, recheck: id => mode === "compose" && step === 2 ? void action(signal => id ? readSource(id, signal) : scan(signal)) : checkBundle() }));
  function chooseTarget(row) {
    if (row.packageName === target?.packageName && !!row.new === !!target?.new) return;
    if (target && dirty) askTarget(row); else applyTarget(row);
  }
  function applyTarget(row) {
    askTarget(null);
    // The active retry already owns this record; remounting would restore the previously selected target from memory.
    if (!row.resourceId && row.recordId && !row.pendingId && row.recordId !== draftRecord?.id) onResubmit(row.recordId); else selectTarget(row);
  }
  function removeMissing(projectId, entryId) {
    setSelection(previous => { const next = { ...previous }; if (entryId !== undefined) { next[projectId] = next[projectId].filter(value => value !== entryId); if (!next[projectId].length) delete next[projectId]; } else delete next[projectId]; return next; }); invalidate();
  }
  const viewPending = () => { setOpen(false); onViewSubmission(pending?.id ?? target?.pendingId); };
  const closeForm = () => dirty ? show("discard") : sidebar ? onAbandoned() : setOpen(false);
  useLayoutEffect(() => {
    if (sidebar?.requestClose && !busy && !dialog) {
      sidebar.requestClose = false;
      closeForm();
    }
  }, [sidebar?.requestClose,busy,dialog]);
  const drawerFooter = [
    h("div", { key: "left", className: "mp-author-footer-actions" }, h(Button, { disabled: busy || !!attempt.current, onClick: closeForm }, msg("cancel")), step > 1 && h(Button, { disabled: busy || !!attempt.current, onClick: () => setStep(step - 1) }, msg("back"))),
    h("div", { key: "right", className: "mp-author-footer-actions" }, h("small", { className: "mp-footer-help" }, [msg("chooseAPluginFirst"), msg("nextCheckTheComponentsAndVersionChanges"), msg("submissionLocksTheseContents")][step - 1]),
      step === 1 ? h(Button, { primary: true, disabled: busy || historyError || targets === null || !target || !name.trim() || !!textError || !!pending || !!target?.pendingId, onClick: prepare }, msg("nextPrepareVersion")) :
        step === 2 ? h(Button, { primary: true, "aria-label": msg("checkFullBundle"), disabled: busy || !!pending || (mode === "compose" ? !packageName || !version || !Object.keys(selection).length || !!missing.length : !existing), onClick: checkBundle }, busy ? msg("checking3") : msg("checkAndPreview")) :
          h(Button, { primary: true, disabled: busy || !chosen || !newer || !!pending || !!textError || !name.trim() || !notes.trim() || !!attempt.current, onClick: confirm }, msg("submitForReview"))),
  ];
  return h("div", { className: "mp-author" },
    !sidebar && h("div", { className: "mp-section-heading mp-author-heading" }, h("div", null, h("h2", { className: "mp-section-title" }, msg("mySubmissions")), h("p", { className: "mp-help" }, msg("selectAPreviousPluginOrCreateOne"))), h(Button, { primary: true, "aria-label": dirty ? msg("continueSubmission") : msg("newSubmission"), onClick: () => setOpen(true) }, dirty ? msg("continueSubmission") : msg("newSubmission2"))),
    sidebar ? null : historyError ? h(Notice, { title: msg("couldNotLoadPluginHistory") }, error ? error() : msg("tryAgainToContinue"), h(Button, { disabled: busy, onClick: () => void action(loadHistory) }, msg("reloadHistory"))) : targets === null ? h("p", { role: "status" }, msg("loadingPreviousPlugins")) :
      h(AuthorHistory, { targets, busy: !!attempt.current || busy, records, select: applyTarget, view: onViewSubmission, history: () => document.querySelector(".mp-submission-records")?.scrollIntoView({ block: "start", behavior: "smooth" }) }),
    open && h(Dialog, { inline: !!sidebar, title: draftRecord ? msg("editAndResubmit2") : target?.new ? msg("newPluginSubmission") : msg("newSubmission"), subtitle: msg("pluginsMySubmissions"), className: "mp-author-drawer", headerContent: h(AuthorSteps, { step }), busy, close: closeForm, footer: drawerFooter },
      (pending || target?.pendingId) && h(Notice, { title: msg("thisPluginIsAlreadyUnderReview") }, msg("theCurrentReleaseIsUnaffectedViewThe"), h(Button, { onClick: viewPending }, msg("viewPendingSubmission"))),
      step === 1 && h(AuthorIdentity, { targets, records, target, search, setSearch, select: chooseTarget, name, setName, busy, historyError, retryHistory: () => void action(loadHistory), draftRecord }),
      step === 2 && h(AuthorPreparation, { mode, setMode: key => key !== mode && (chosen || Object.keys(selection).length || existing ? askSwitch(key) : changeMode(key)), name, target, packageName, setPackageName: value => { setPackageName(value); invalidate(); }, version, setVersion: value => { setVersion(value); invalidate(); }, projects: projects.filter(row => discovery[discovery.view === "directory" ? "directoryIds" : "installedIds"].includes(row.id)), discovery, setDiscovery: view => setDiscovery(previous => ({ ...previous, view })), openDirectory: () => setPickerOpen(true), sourceCode, gitBusy, inspectGit: source => void refreshGit(null, source), sources, selection, existing, setExisting: id => { setExisting(id); invalidate(); }, sourceSearch, setSourceSearch, displayName, busy, refresh: () => { invalidate(); void action(scan); }, readSource: id => void action(signal => readSource(id, signal)), toggleSource, limits, missing, removeMissing, issues, chosen }),
      step >= 2 && h(AuthorCheckResults, { mode, projects, sources, selection, existing, issues, busy, chosen, recheck: checkBundle }),
      step === 3 && chosen && memory.changes && h(Notice, { title: msg("submissionChanges") }, memory.changes),
      step === 3 && chosen && h(AuthorReview, { chosen, target, name, mode, notes, setNotes, newer, draftRecord, sourceCode, gitBusy, gitError, refreshGit: () => void refreshGit(chosen) }),
      registered && h(Notice, { title: msg("updateExistingPlugin") }, msg("compareAgainstTheCurrentReleaseAndKeep"), h(Button, { disabled: busy, onClick: () => { setTarget({ packageName: registered.packageName, resourceId: registered.resourceId, highest: registered.highest, name: registered.current?.name, definition: registered.current?.definition }); setRegistered(null); choose(null); setStep(2); } }, msg("switchToUpdate"))),
      textError && h("p", { role: "alert", className: "mp-error-text" }, textError), issueView(),
      sidebar && issues.length > 0 && h(Button, { disabled:busy, onClick: () => {
        const diagnosis = issues.map(issue => authorIssueDescription(issue, {name,packageName,packageVersion:version,sources}).copyText).join("\n\n");
        void sidebar.repair(diagnosis).catch(e => report(() => () => pluginFeedback(e,"tryAgainToContinue")));
      } }, msg("submissionPlan"))),
    pickerOpen && h(AuthorDirectoryPicker, { remote, onDenied, selectedId: discovery.directory?.id, close: () => setPickerOpen(false), choose: selectedDirectory }),
    switchTarget && h(Dialog, { title: msg("changeTheSelectedPlugin"), confirm: true, close: () => askTarget(null), footer: [h(Button, { key: "cancel", onClick: () => askTarget(null) }, msg("keepCurrentPlugin")), h(Button, { key: "change", primary: true, onClick: () => applyTarget(switchTarget) }, msg("confirmChange"))] }, h("p", null, msg("loadingAnotherPluginResetsTheVersionSelected"))),
    switchTo && h(Dialog, { title: msg("switchPreparationMethod"), confirm: true, close: () => askSwitch(null), footer: [h(Button, { key: "cancel", onClick: () => askSwitch(null) }, msg("keepEditing")), h(Button, { key: "switch", primary: true, onClick: () => changeMode(switchTo) }, msg("confirmSwitch"))] }, h("p", null, msg("sourcesAndPreviewWillBeClearedPlugin"))),
    dialog === "discard" && h(Dialog, { title: msg("discardThisSubmission"), confirm: true, close: () => show(null), footer: [h(Button, { key: "keep", onClick: () => show(null) }, msg("keepEditing")), h(Button, { key: "drop", onClick: abandon }, msg("discardSubmission"))] }, h("p", null, msg("unsavedSelectionsAndInputWillBeCleared"))),
    dialog === "confirm" && h(Dialog, { title: msg("submitThisVersionForReview"), confirm: true, close: () => { attempt.current = null; show(null); }, footer: [h(Button, { key: "back", onClick: () => { attempt.current = null; show(null); } }, msg("cancel")), h(Button, { key: "submit", primary: true, onClick: submit }, msg("confirmSubmission"))] },
      h("strong", null, name + " v" + chosen.packageVersion), h("p", { className: "mp-mono" }, chosen.packageName), h("p", null, msg("theBundleItsComponents") + componentCount(chosen.components) + msg("dependenciesAndNotesWillBeLockedAs")), h("p", null, notes), h("p", null, chosen.resourceId ? msg("updatingDoesNotExpandExistingPermissions") : msg("afterTheFirstReviewAnAdministratorMust"))),
    dialog === "progress" && h(Dialog, { title: msg("submitPluginVersion"), confirm: true, busy, close: abandon, footer: !busy && [h(Button, { key: "cancel", disabled: busy, onClick: abandon }, msg("cancel")), h(Button, { key: "retry", primary: true, disabled: busy, onClick: submit }, msg("checkPreviousSubmission"))] }, h("p", { role: "status" }, progress ? msg(progress) : msg("previousSubmissionUnconfirmed") + (attempt.current?.operationId ?? "")), issueView()));
}
