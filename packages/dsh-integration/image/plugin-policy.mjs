import { createHash } from "node:crypto";
import { validId } from "./plugin-ledger.mjs";
import { apiError } from "./api.mjs";

const digest = (items) => createHash("sha256").update(JSON.stringify(items)).digest("hex");
const byResource = (a, b) => (a.resourceId < b.resourceId ? -1 : a.resourceId > b.resourceId ? 1 : 0);
const reasons = new Set(["allowed", "unavailable", "organization", "dependency", "identity"]);

/** Bind each bounded request to the exact installed versions in canonical platform order. */
export function policyRequests(rows, generation) {
  const sorted = rows.map(({ resourceId, active }) => ({ resourceId, versionId: active.versionId })).sort(byResource);
  if (
    !Number.isInteger(generation) ||
    generation < 0 ||
    generation > 2147483647 ||
    sorted.some((i) => !validId(i.resourceId) || !validId(i.versionId)) ||
    new Set(sorted.map((i) => i.resourceId)).size !== sorted.length ||
    new Set(sorted.map((i) => i.versionId)).size !== sorted.length
  )
    throw Error("invalid-policy-binding");
  const requests = [];
  for (let i = 0; i < sorted.length; i += 128) {
    const items = sorted.slice(i, i + 128);
    requests.push({ format: 1, generation, requestDigest: digest(items), items });
  }
  return requests;
}

/** Keep the previous verdict when a complete matching response was not observed. */
export function policyForReply(previous, request, reply) {
  if (
    !reply ||
    reply.format !== 1 ||
    reply.complete !== true ||
    reply.generation !== request.generation ||
    reply.requestDigest !== request.requestDigest ||
    !Array.isArray(reply.items) ||
    reply.items.length !== request.items.length
  )
    return previous;
  const expected = new Set(request.items.map((x) => `${x.resourceId}:${x.versionId}`));
  const seen = new Set();
  const canonical = [];
  for (const item of reply.items) {
    if (!item) return previous;
    const key = `${item.resourceId}:${item.versionId}`;
    if (
      !expected.has(key) ||
      seen.has(key) ||
      typeof item.allowed !== "boolean" ||
      !reasons.has(item.reason) ||
      item.allowed !== (item.reason === "allowed")
    )
      return previous;
    seen.add(key);
    canonical.push({
      resourceId: item.resourceId,
      versionId: item.versionId,
      allowed: item.allowed,
      reason: item.reason,
    });
  }
  return digest(canonical.sort(byResource)) === reply.policyDigest ? reply : previous;
}

/** Only the signed runtime's explicit identity rejection is authoritative. */
export async function workspaceDenial(response) {
  if (response.status !== 403 || response.headers.get("content-type")?.split(";")[0].trim() !== "application/json")
    return null;
  const error = apiError(await response.json().catch(() => null), response);
  return error?.code === "PLUGIN_WORKSPACE_DENIED" ? { code: error.code, binding: error.details?.binding } : null;
}

/** Poll immediately and coalesce native changes during a read. Host disposal owns the signal and timer. */
export function startPolicySync(sync, signal, interval = 5000) {
  let active = false,
    queued = false,
    timer;
  async function wake() {
    if (signal.aborted) return;
    clearTimeout(timer);
    if (active) {
      queued = true;
      return;
    }
    active = true;
    try {
      await sync(signal);
    } catch {
      // An incomplete read keeps the last known decision. The periodic retry also covers startup.
    } finally {
      active = false;
      if (!signal.aborted) timer = setTimeout(wake, queued ? 0 : interval);
      queued = false;
    }
  }
  signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
  void wake();
  return wake;
}
