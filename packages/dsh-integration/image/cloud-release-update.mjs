import { join } from "node:path";
import { bootstrapApi, checkRelease, releaseDigest, releaseInstance, releaseRoot } from "./cloud-release-install.mjs";

const failures = new Set(["DOWNLOAD_FAILED", "INTEGRITY_FAILED", "START_FAILED", "RELEASE_CHANGED", "INCOMPATIBLE_BASE"]);
const digestOrEmpty = value => value === null || typeof value === "string" && releaseDigest.test(value);

/** Manages cloud release state while leaving native process and relay transport ownership with the relay. */
export function createReleaseUpdate(config, { prepareOverlay, discardOverlay, stop, start, ready, report }) {
  const { instanceId, dshVersion, installer, initial } = config;
  let selectedSha256 = null;
  let operation = null;
  let active = false;
  let confirmed;

  function status() {
    return {
      api: 1, dshVersion, bootstrapApi, selectedSha256, operation,
      runningSha256: ready() ? selectedSha256 : null,
    };
  }

  async function activate(target, manifest) {
    const overlay = await prepareOverlay(join(releaseRoot, target), manifest);
    let started = false;
    try {
      if (operation) operation.phase = "restarting";
      await stop();
      if (selectedSha256 !== target) {
        await installer("activate", target);
        selectedSha256 = target;
      }
      started = true;
      await start(overlay);
      if (operation) operation.phase = "ready";
    } finally {
      if (!started) await discardOverlay(overlay.root);
    }
  }

  function schedule(task) {
    active = true;
    void (async () => {
      try {
        await task();
      } catch (error) {
        const code = failures.has(error.code) ? error.code : "START_FAILED";
        if (operation) Object.assign(operation, { phase: "failed", errorCode: code });
        report(code, operation);
      } finally {
        active = false;
        await installer("cleanup", selectedSha256).catch(() => report("CLEANUP_FAILED", operation));
      }
    })();
  }

  function startSelected(fromBoot = false) {
    if (active || !fromBoot && selectedSha256 === null) return false;
    operation = null;
    confirmed = undefined;
    schedule(async () => {
      const selected = await installer("selected");
      if (selected) {
        selectedSha256 = selected.sha256;
        await activate(selected.sha256, selected.manifest);
      } else if (fromBoot) {
        const release = checkRelease(JSON.parse(initial ?? "null"), dshVersion);
        await activate(release.sha256, await installer("prepare", release));
      }
    });
    return true;
  }

  function apply(value) {
    const rejected = (code, status = 409) => ({ status, body: { code, error: code } });
    if (!value || typeof value !== "object" || Object.keys(value).length !== 5 ||
        typeof value.requestId !== "string" || !releaseInstance.test(value.requestId) ||
        typeof value.expectedInstanceId !== "string" || !releaseInstance.test(value.expectedInstanceId) ||
        !digestOrEmpty(value.expectedRunningSha256) || !digestOrEmpty(value.expectedRecommendedSha256) ||
        value.expectedRecommendedSha256 === null)
      return rejected("INVALID_REQUEST", 400);
    if (value.expectedInstanceId !== instanceId) return rejected("INSTANCE_CHANGED");
    let release;
    try { release = checkRelease(value.release, dshVersion); }
    catch (error) { return rejected(error.code, error.code === "INCOMPATIBLE_BASE" ? 409 : 400); }
    if (release.sha256 !== value.expectedRecommendedSha256) return rejected("RELEASE_CHANGED");
    const accepted = { requestId: value.requestId, targetSha256: release.sha256 };
    if (operation?.requestId === value.requestId) {
      if (operation.targetSha256 !== release.sha256 || confirmed?.running !== value.expectedRunningSha256 ||
          confirmed?.bytes !== release.bytes) return rejected("STATE_CHANGED");
      return active && ["preparing", "restarting"].includes(operation.phase) ?
        { status: 202, body: accepted } : { status: 200, body: operation };
    }
    if (active) return rejected("BUSY");
    if (value.expectedRunningSha256 !== status().runningSha256) return rejected("STATE_CHANGED");
    confirmed = { running: value.expectedRunningSha256, bytes: release.bytes };
    operation = { ...accepted, phase: "preparing", errorCode: null };
    schedule(async () => await activate(release.sha256, await installer("prepare", release)));
    return { status: 202, body: accepted };
  }

  return { startSelected, apply, status, active: () => active };
}
