import { defaultBrand, parseBrand } from "@mothership/ui/brand";
import { apiData } from "../api.mjs";
import { dshManagedAppearancePath, dshWorkbenchAppearancePath, readDshWorkbenchTheme } from "../../contracts.ts";

async function decodeBrandImages(brand, signal) {
  const sources = [brand.logo, brand.favicon, brand.loginBackground].filter(Boolean);
  if (!sources.length) return true;
  if (typeof Image !== "function") return true;
  try {
    await Promise.race([
      Promise.all(sources.map(async src => {
        const image = new Image();
        image.src = src;
        await image.decode();
      })),
      new Promise((_, reject) => {
        if (signal.aborted) reject(new Error("aborted"));
        else signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      }),
    ]);
    return !signal.aborted;
  } catch {
    return false;
  }
}

function sameBrand(a, b) {
  const keysA = Object.keys(a);
  if (keysA.length !== Object.keys(b).length) return false;
  return keysA.every(key => a[key] === b[key]);
}

/**
 * Atomically refreshes brand, visualTheme and themeKey together:
 * - Unchanged unwrapped data payloads are a zero-cost no-op (independent of per-request UUID requestId).
 * - Transient network / 5xx / timeout errors (including image decode timeouts) retain the last good presentation.
 * - Explicit 401/403 revocation or a valid 200 changing or clearing visualTheme/themeKey revokes the old theme immediately.
 */
export function createPresentationStore({
  consoleUrl,
  fetchAppearance = (signal, digest) => fetch(consoleUrl
    ? dshManagedAppearancePath + (digest ? "&digest=" + digest : "")
    : dshWorkbenchAppearancePath, {
    credentials: "same-origin", cache: "no-store", redirect: "error", signal,
  }),
  decodeImages = decodeBrandImages,
  timeoutMs = 1500,
} = {}) {
  let snapshot = { brand: defaultBrand, visualTheme: undefined, themeKey: undefined };
  let hasLoaded = false;
  let initialSettled = false;
  let refreshQueued = false;
  let access = "active";
  let retryOnConnection = false;
  let lastPayload;
  let sceneDigest;
  let lastThemeJson = "null";
  let revision = 0;
  let invalidated = 0;
  let active = true;
  let inFlight;
  const listeners = new Set();

  function commit(next) {
    if (sameBrand(snapshot.brand, next.brand) &&
        snapshot.visualTheme === next.visualTheme &&
        snapshot.themeKey === next.themeKey) return;
    snapshot = next;
    for (const listener of listeners) listener();
  }

  // Older gateways also return 401 on these two reads while the cloud target restarts.
  // A connection denial or a 403 is terminal until a new handoff replaces this page.
  function revoke(readStatus) {
    if (access === "revoked") return;
    // Without a console URL there is no connection probe. A new focus can only request a bare brand.
    access = readStatus !== 401 ? "revoked" : consoleUrl ? "unverified" : "active";
    retryOnConnection = access === "unverified";
    revision++;
    refreshQueued = false;
    inFlight?.abort();
    inFlight = undefined;
    lastPayload = undefined;
    sceneDigest = undefined;
    lastThemeJson = "null";
    commit({ brand: defaultBrand, visualTheme: undefined, themeKey: undefined });
  }

  async function refresh() {
    if (!active || access !== "active") return;
    retryOnConnection = false;
    const pending = ++revision;
    inFlight?.abort();
    const controller = new AbortController();
    inFlight = controller;
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchAppearance(controller.signal, sceneDigest);
      if (pending !== revision || !active || controller.signal.aborted) return;
      if (response.status === 401 || response.status === 403) {
        void response.body?.cancel?.().catch(() => {});
        revoke(response.status);
        return;
      }
      if (response.status === 503) retryOnConnection = true;
      if (!response.ok || pending <= invalidated) return;
      const rawText = await response.text();
      if (pending !== revision || pending <= invalidated || !active || controller.signal.aborted) return;
      const data = apiData(JSON.parse(rawText), response);
      const payloadKey = JSON.stringify(data);
      if (hasLoaded && payloadKey === lastPayload) return;
      const isEnvelope = !!data && typeof data === "object" && Object.hasOwn(data, "brand");
      const rawBrand = isEnvelope ? data.brand : data;
      // A hit can reuse only this handoff's live scene. Branding is independent of the theme package.
      const reuse = isEnvelope && data.unchanged === true && sceneDigest && data.digest === sceneDigest &&
        data.themeKey === snapshot.themeKey && !!snapshot.visualTheme?.scene;
      const parsedTheme = reuse ? snapshot.visualTheme :
        consoleUrl && isEnvelope ? (readDshWorkbenchTheme(data.visualTheme) ?? undefined) : undefined;
      const nextThemeJson = reuse ? lastThemeJson : JSON.stringify(parsedTheme ?? null);
      const nextTheme = hasLoaded && nextThemeJson === lastThemeJson ? snapshot.visualTheme : parsedTheme;
      const nextKey = nextTheme && typeof data.themeKey === "string" ? data.themeKey : undefined;
      const parsedBrand = parseBrand(rawBrand) ?? defaultBrand;
      const needsDecode = parsedBrand !== defaultBrand && !(hasLoaded && sameBrand(parsedBrand, snapshot.brand));
      const themeChanged = nextThemeJson !== lastThemeJson || nextKey !== snapshot.themeKey;
      // Revoking or switching away from an active theme must survive a stalled brand decode.
      // Defer caching the new payload until its brand is ready.
      if (needsDecode && snapshot.visualTheme && themeChanged) {
        lastPayload = undefined;
        sceneDigest = undefined;
        lastThemeJson = "null";
        commit({ brand: snapshot.brand, visualTheme: undefined, themeKey: undefined });
      }
      const decoded = needsDecode ? await decodeImages(parsedBrand, controller.signal) : true;
      if (pending !== revision || pending <= invalidated || !active || controller.signal.aborted) return;
      const resolvedBrand = decoded ? parsedBrand : defaultBrand;
      hasLoaded = true;
      lastPayload = decoded ? payloadKey : undefined;
      sceneDigest = nextTheme?.scene && nextKey && typeof data.digest === "string" && /^[a-f0-9]{64}$/.test(data.digest)
        ? data.digest : undefined;
      lastThemeJson = nextThemeJson;
      commit({ brand: resolvedBrand, visualTheme: nextTheme, themeKey: nextKey });
    } catch {
      // Transient network/timeout/parse failure preserves the last verified presentation.
    } finally {
      clearTimeout(timer);
      if (inFlight === controller) {
        inFlight = undefined;
        initialSettled = true;
        if (refreshQueued) {
          refreshQueued = false;
          void refresh();
        }
      }
    }
  }

  const onFocus = () => {
    // An early focus event must not restart the initial appearance deadline.
    if (!initialSettled && inFlight) refreshQueued = true;
    else void refresh();
  };

  const onChange = () => {
    // Keep the first deadline and process denials, but never publish a superseded 200.
    invalidated = revision;
    onFocus();
  };

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    refresh,
    revoke,
    // A verified reconnect replaces any pending read, including one started during the probe.
    // A completed denial needs a probe started after that denial.
    beginConnectionCheck(recovering = false) {
      const checked = revision;
      const retry = retryOnConnection;
      return () => {
        if (!active || access === "revoked") return;
        if (recovering && inFlight) return refresh();
        if (!retry || checked !== revision) return;
        access = "active";
        return refresh();
      };
    },
    start({ onVisible = false } = {}) {
      active = true;
      if (!hasLoaded) initialSettled = false;
      let pendingTimer;
      const resume = () => {
        if (!onVisible) return onFocus();
        clearTimeout(pendingTimer);
        if (document.visibilityState !== "hidden") pendingTimer = setTimeout(onFocus, 50);
      };
      if (onVisible) document.addEventListener("visibilitychange", resume);
      window.addEventListener("focus", resume);
      window.addEventListener("mothership:appearance-change", onChange);
      void refresh();
      return () => {
        active = false;
        refreshQueued = false;
        revision++;
        inFlight?.abort();
        inFlight = undefined;
        clearTimeout(pendingTimer);
        if (onVisible) document.removeEventListener("visibilitychange", resume);
        window.removeEventListener("focus", resume);
        window.removeEventListener("mothership:appearance-change", onChange);
      };
    },
  };
}
