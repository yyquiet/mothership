import { dshUsageRequestTimeoutMs } from "../../contracts.ts";

const pollInterval = 15_000;
const leaseLimit = 30_000;
const emptyDetail = {
  runFailure: null, runStatus: "idle", result: null, stack: [], restoringDetail: false,
  detailFailure: null, detail: null, detailStatus: "idle", fileFailure: null, filePath: null, file: null, fileStatus: "idle",
};
const emptyUsage = { usageFailure: null, usage: null, usageStatus: "idle" };
const emptyPreferences = { preferenceFailure: null, preferencePending: null, preferenceError: null, preferenceNotice: null };
const emptyData = { catalogFailure: null, catalog: null, ...emptyUsage, ...emptyDetail, ...emptyPreferences };

function hasVersion(catalog, { id, versionId }) {
  return catalog?.resources.some(resource => resource.id === id && resource.versions.some(version => version.versionId === versionId));
}

function sameContext(a, b) {
  return a.workspaceId === b.workspaceId && a.organizationId === b.organizationId &&
    a.accountName === b.accountName && a.binding === b.binding;
}

function previousPeriod(usage, catalog) {
  return usage && Date.parse(usage.period.end) <= Date.parse(catalog.updatedAt);
}

/** Owns the in-memory display lease, request lifetimes, and exact-version navigation for one plugin instance. */
export function createResourceViewerState({
  api, now = () => performance.now(), setTimer = setTimeout, clearTimer = clearTimeout,
}) {
  let snapshot = { status: "loading", refreshing: false, notice: null, ...emptyData };
  let expiredSnapshot;
  let resumeDetail;
  let active = false;
  let visible = true;
  let online = true;
  let connection;
  let connectionSeen = false;
  let disposed = false;
  let expiresAt = 0;
  let expiryTimer;
  let pollTimer;
  const requests = new Map();
  const subscribers = new Set();

  const current = () => snapshot.stack.at(-1);
  const isOpen = () => !disposed && active && visible;
  const isConnected = () => online && (!connectionSeen || connection !== undefined);
  const canRead = () => isOpen() && isConnected() && snapshot.status !== "denied";
  const hasLease = () => snapshot.catalog !== null && now() < expiresAt;
  const hasExpiredLease = () => snapshot.catalog !== null && !hasLease();
  const canOpen = () => canRead() && hasLease() && snapshot.status === "ready";

  function replace(next) {
    snapshot = next;
    expiredSnapshot = undefined;
    for (const listener of subscribers) listener();
  }

  function publish(patch) {
    replace({ ...snapshot, ...patch });
  }

  function getSnapshot() {
    if (!hasExpiredLease()) return snapshot;
    // Reads can run before a delayed timer. React needs the same sanitized object until the store changes.
    return expiredSnapshot ??= { ...snapshot, ...emptyData, status: isConnected() ? "loading" : "offline", notice: null };
  }

  function cancel(channel) {
    const request = requests.get(channel);
    if (!request) return;
    requests.delete(channel);
    clearTimer(request.timer);
    request.controller.abort();
  }

  function cancelAll() {
    for (const channel of requests.keys()) cancel(channel);
  }

  function clearDetails() {
    cancel("detail");
    cancel("run");
    cancel("file");
    return emptyDetail;
  }

  function purge() {
    cancel("usage");
    cancel("preference");
    clearTimer(expiryTimer);
    expiresAt = 0;
    clearDetails();
    return emptyData;
  }

  function deny() {
    resumeDetail = undefined;
    cancelAll();
    clearTimer(pollTimer);
    publish({ ...purge(), status: "denied", refreshing: false, notice: null });
  }

  function disconnect() {
    cancelAll();
    clearTimer(pollTimer);
    const retained = hasLease();
    publish({ ...(retained ? clearDetails() : purge()), status: retained ? "stale" : "offline",
      refreshing: false, notice: null, ...emptyPreferences,
      ...(retained && snapshot.usageStatus === "loading" && { usageStatus: snapshot.usage ? "ready" : "error" }) });
  }

  // Each channel owns the right to publish its result. Abort alone cannot stop a completed or uncooperative read.
  function request(channel, args, succeed, fail) {
    cancel(channel);
    const controller = new AbortController();
    const pending = { controller, startedAt: now(), refreshUsage: false };
    const finish = (error, data) => {
      if (requests.get(channel) !== pending) return;
      requests.delete(channel);
      clearTimer(pending.timer);
      if (error?.status === 401 || error?.status === 403) deny();
      else if (channel !== "catalog" && hasExpiredLease()) expire();
      else if (error) fail(error);
      else succeed(data, pending);
    };
    requests.set(channel, pending);
    pending.timer = setTimer(() => {
      controller.abort();
      finish({ transport: true, timeout: true });
    }, channel === "usage" ? dshUsageRequestTimeoutMs : leaseLimit);
    api[channel](args, controller.signal).then(data => finish(null, data), finish);
    return pending;
  }

  function expire() {
    if (!snapshot.catalog) return;
    const remaining = expiresAt - now();
    if (remaining > 0) {
      // Timer delays can be truncated to whole milliseconds and fire before the monotonic deadline.
      clearTimer(expiryTimer);
      expiryTimer = setTimer(expire, Math.ceil(remaining));
      return;
    }
    const next = getSnapshot();
    purge();
    replace(next);
  }

  function poll() {
    clearTimer(pollTimer);
    if (!canRead()) return;
    pollTimer = setTimer(() => {
      poll();
      readCatalog();
    }, pollInterval);
  }

  function readUsage(retryPrevious = true) {
    if (!canOpen() || requests.has("usage")) return;
    publish({ usageStatus: "loading", usageFailure: null });
    request("usage", undefined, usage => {
      if (!canOpen()) return;
      if (!previousPeriod(usage, snapshot.catalog)) {
        publish({ usage, usageStatus: "ready" });
      } else if (retryPrevious) {
        // A catalog can cross the month boundary while the first usage response is still in flight.
        publish({ usage: null });
        readUsage(false);
      } else {
        publish({ usage: null, usageStatus: "error" });
      }
    }, error => {
      publish({ usage: null, usageStatus: "error", usageFailure: error, ...(error.transport ? clearDetails() : {}) });
    });
  }

  function catalogFailed(error) {
    resumeDetail = undefined;
    cancel("usage");
    if (error.status === 404 || error.invalid) {
      publish({ ...purge(), catalogFailure: error, status: "unavailable", refreshing: false, notice: null });
    } else {
      const retained = hasLease();
      publish({ ...(retained ? clearDetails() : purge()), status: retained ? "stale" : "offline",
        refreshing: false, notice: null, catalogFailure: error,
        ...(retained && snapshot.usageStatus === "loading" && { usageStatus: snapshot.usage ? "ready" : "error" }) });
    }
  }

  function acceptCatalog(catalog, pending) {
    const deadline = pending.startedAt + Math.min(catalog.leaseMs, leaseLimit);
    if (now() >= deadline) {
      catalogFailed({ transport: true });
      return;
    }
    const previous = snapshot.catalog?.context;
    const changed = previous && !sameContext(previous, catalog.context);
    const previousLeaseExpired = hasExpiredLease();
    const newPeriod = previousPeriod(snapshot.usage, catalog);
    const shouldReadUsage = pending.refreshUsage || changed || previousLeaseExpired || newPeriod || snapshot.status !== "ready";
    let updates = {};
    if (changed || previousLeaseExpired) {
      updates = { ...purge(), notice: null };
    } else if (snapshot.stack.some(target => !hasVersion(catalog, target)) ||
      snapshot.detail?.resource.kind === "extensionResource" && snapshot.detail.version.current &&
      !catalog.resources.some(item => item.id === current().id && item.current && item.versionId === current().versionId)) {
      updates = { ...clearDetails(), notice: "revoked" };
    }
    if (newPeriod) {
      cancel("usage");
      Object.assign(updates, emptyUsage);
    }
    clearTimer(expiryTimer);
    expiresAt = deadline;
    expiryTimer = setTimer(expire, deadline - now());
    const resume = resumeDetail;
    resumeDetail = undefined;
    const sameScope = resume && sameContext(resume.context, catalog.context);
    const canResume = sameScope && resume.stack.every(item => hasVersion(catalog, item));
    if (sameScope && !canResume) updates.notice = "revoked";
    publish({ ...updates, restoringDetail: !!canResume, status: "ready", catalog, catalogFailure: null, refreshing: false });
    if (shouldReadUsage) readUsage();
    if (canResume) moveTo(resume.stack, resume.filePath);
  }

  function readCatalog(refreshUsage = false) {
    if (!canRead()) return;
    let pending = requests.get("catalog");
    if (!pending) {
      publish({ refreshing: true });
      pending = request("catalog", undefined, acceptCatalog, catalogFailed);
    }
    pending.refreshUsage ||= refreshUsage;
  }

  function restart() {
    if (snapshot.status === "denied") return;
    cancelAll();
    publish({ ...purge(), restoringDetail: !!resumeDetail, status: isConnected() ? "loading" : "offline", refreshing: false, notice: null });
    poll();
    readCatalog(true);
  }

  function moveTo(stack, preferredPath) {
    const target = stack.at(-1);
    if (!canOpen() || !stack.every(item => hasVersion(snapshot.catalog, item))) return;
    publish({ ...clearDetails(), stack, filePath: preferredPath ?? null, detailStatus: "loading", notice: null });
    request("detail", target, detail => {
      if (!canOpen() || !hasVersion(snapshot.catalog, target)) return;
      publish({ detail, detailStatus: "ready", filePath: null });
      const files = detail.files ?? [];
      const initialFile = files.find(file => file.path === preferredPath) ?? files.find(file => file.path === "SKILL.md") ?? files[0];
      if (initialFile) openFile(initialFile.path);
    }, error => {
      if (error.status === 404) revokeDetail();
      else if (error.transport) catalogFailed(error);
      else publish({ detailStatus: "error", detailFailure: error });
    });
  }

  function revokeDetail() {
    const { id, versionId } = current();
    const resources = snapshot.catalog.resources.flatMap(resource => {
      if (resource.id !== id) return [resource];
      // The default summary contains the revoked version's description. A fresh catalog supplies its replacement.
      if (resource.versionId === versionId) return [];
      return [{ ...resource, versions: resource.versions.filter(version => version.versionId !== versionId) }];
    });
    const refreshUsage = requests.get("catalog")?.refreshUsage;
    cancel("catalog");
    publish({ ...clearDetails(), catalog: { ...snapshot.catalog, resources }, notice: "revoked" });
    readCatalog(refreshUsage);
  }

  function openFile(path) {
    const target = current();
    if (!canOpen() || !target || !snapshot.detail?.files?.some(file => file.path === path)) return;
    publish({ file: null, fileFailure: null, filePath: path, fileStatus: "loading" });
    request("file", { ...target, path }, file => {
      if (canOpen() && hasVersion(snapshot.catalog, target)) publish({ file, fileStatus: "ready" });
    }, error => {
      if (error.status === 404) revokeDetail();
      else if (error.transport) catalogFailed(error);
      else publish({ file: null, fileStatus: "error", fileFailure: error });
    });
  }

  function run(input) {
    const target = current();
    if (!canOpen() || !target || snapshot.runStatus === "loading" ||
      snapshot.detail?.resource.kind !== "extensionResource" || !snapshot.detail.version.current) return;
    publish({ runStatus: "loading", runFailure: null, result: null });
    request("run", { ...target, input, binding: snapshot.catalog.context.binding }, result => {
      if (canOpen() && hasVersion(snapshot.catalog, target)) publish({ runStatus: "ready", result: result.text });
    }, error => {
      if (error.status === 404) revokeDetail();
      else publish({ runStatus: "error", runFailure: error, result: null });
    });
  }

  function setPreference(id, enabled) {
    const item = snapshot.catalog?.resources.find(resource => resource.id === id);
    if (!canOpen() || snapshot.preferencePending || !item?.preference || typeof enabled !== "boolean" || item.preference.enabled === enabled) return;
    publish({ preferencePending: id, preferenceFailure: null, preferenceError: null, preferenceNotice: null });
    request("preference", { id, enabled, revision: item.preference.revision, binding: snapshot.catalog.context.binding }, result => {
      publish({ preferencePending: null });
      if (!canOpen()) {
        if (canRead()) { cancel("catalog"); readCatalog(); }
        return;
      }
      // A catalog issued before the mutation may still carry the old revision. It cannot publish after this write.
      const refreshUsage = requests.get("catalog")?.refreshUsage;
      cancel("catalog");
      const current = snapshot.catalog.resources.find(resource => resource.id === id);
      // Polls may already know a newer choice or a loss of direct access. A late write cannot undo either.
      const applicable = current?.access === "direct" && current.current && current.preference && current.preference.revision <= result.preference.revision;
      const resources = snapshot.catalog.resources.map(resource => resource.id === id && applicable ? { ...resource, preference: result.preference } : resource);
      publish({ catalog: { ...snapshot.catalog, resources },
        preferenceNotice: applicable ? "preferenceSavedTheWorkspaceWillSyncAutomatically" : "theCatalogHasChangedYourLatestChoices" });
      readCatalog(refreshUsage);
    }, error => {
      publish({ preferencePending: null, preferenceFailure: error, preferenceError: error.status === 409
        ? "yourPreferenceChangedElsewhereRefreshingTheCatalog" : "couldNotConfirmTheSaveRefreshThe" });
      if (error.status === 409) { cancel("catalog"); readCatalog(); }
    });
  }

  return {
    getSnapshot,
    subscribe(listener) {
      subscribers.add(listener);
      return () => subscribers.delete(listener);
    },
    setActive(value) {
      if (disposed || active === value) return;
      resumeDetail = undefined;
      active = value;
      restart();
    },
    setVisible(value) {
      if (disposed || visible === value) return;
      // Keep navigation only. The next catalog, detail and file must all pass fresh reads.
      if (!value && current() && snapshot.catalog) {
        resumeDetail = { context: snapshot.catalog.context, stack: snapshot.stack, filePath: snapshot.filePath };
      }
      visible = value;
      restart();
    },
    setOnline(value) {
      if (disposed || online === value) return;
      resumeDetail = undefined;
      online = value;
      if (snapshot.status === "denied") return;
      if (isConnected()) restart();
      else disconnect();
    },
    setConnection(generation) {
      if (disposed || connection === generation) return;
      resumeDetail = undefined;
      connection = generation;
      connectionSeen ||= generation !== undefined;
      if (snapshot.status === "denied") return;
      if (isConnected()) restart();
      else disconnect();
    },
    refresh: () => readCatalog(true),
    refreshUsage: () => readUsage(),
    setPreference,
    run,
    open(id, versionId) { moveTo([{ id, versionId }]); },
    openVersion(versionId) {
      const target = current();
      if (target) moveTo([...snapshot.stack.slice(0, -1), { id: target.id, versionId }]);
    },
    openDependency(id, versionId) {
      if (current()) moveTo([...snapshot.stack, { id, versionId }]);
    },
    back() {
      if (snapshot.stack.length > 1) moveTo(snapshot.stack.slice(0, -1));
    },
    retryDetail() { if (current()) moveTo(snapshot.stack); },
    close() { resumeDetail = undefined; publish(clearDetails()); },
    openFile,
    dispose() {
      if (disposed) return;
      disposed = true;
      resumeDetail = undefined;
      cancelAll();
      clearTimer(pollTimer);
      publish({ ...purge(), status: "loading", refreshing: false, notice: null });
      subscribers.clear();
    },
  };
}
