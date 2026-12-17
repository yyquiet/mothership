import { pluginReason } from "./failures.mjs";
import { pluginBrowserBindingHeader, pluginBrowserPath } from "@mothership/plugins/contracts";
import { apiData, gatewayFailure } from "../api.mjs";

const uuid = (value) => typeof value === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
const strings = (row, fields) => row && fields.every((key) => typeof row[key] === "string");
const list = (check) => (rows) => Array.isArray(rows) && rows.every(check);
const metadata = (row) =>
  strings(row, ["name", "packageName", "packageVersion", "publishedAt"]) &&
  uuid(row.resourceId) &&
  uuid(row.versionId) &&
  typeof row.current === "boolean" &&
  (row.notes === null || typeof row.notes === "string");
const detail = (row) =>
  metadata(row) &&
  /^[a-f0-9]{64}$/.test(row.definition?.sha256) &&
  strings(row.definition, ["description", "dshRange"]) &&
  list((dep) => strings(dep, ["name", "version"]))(row.definition.bundledDependencies) &&
  row.definition.packageName === row.packageName &&
  row.definition.packageVersion === row.packageVersion;
const reasons = ["allowed", "unavailable", "organization", "dependency", "identity", "withdrawn"];
const submission = (row) =>
  strings(row, ["name", "packageName", "packageVersion", "submittedAt", "notes"]) &&
  uuid(row.id) &&
  ["pending", "published", "rejected", "withdrawn"].includes(row.status) &&
  (row.reason === null || typeof row.reason === "string") &&
  Number.isSafeInteger(row.revision) &&
  row.revision >= 1;
const receipt = (row) =>
  row?.source === "workspace-report" &&
  typeof row.fresh === "boolean" &&
  (row.instanceId === null || uuid(row.instanceId)) &&
  (row.observedAt === null || Number.isFinite(Date.parse(row.observedAt))) &&
  uuid(row.resourceId) &&
  (row.versionId === null || uuid(row.versionId)) &&
  ["missing", "disabled", "running", "restart-required", "failed", "unknown"].includes(row.observed) &&
  ["allowed", "denied", "unknown"].includes(row.policy) &&
  typeof row.userEnabled === "boolean";
const uploadState = (row) =>
  uuid(row?.id) &&
  ["uploading", "ready", "invalid", "expired", "deleting", "deleted"].includes(row.status) &&
  typeof row.claimed === "boolean" &&
  Number.isFinite(Date.parse(row.expiresAt)) &&
  (row.status === "ready" ? uuid(row.submissionId) : row.submissionId === null);
const intentPath = (id) => "/upload-intents/" + encodeURIComponent(id);
const versionPath = (id) => "/catalog/" + encodeURIComponent(id) + "/versions";

/** Uses the original browser handoff. The first verified scope is pinned for the lifetime of the Client contribution. */
export function createMarketApi(fetcher = fetch) {
  let binding;
  async function read(path, signal, validate, body) {
    const headers = new Headers({ Accept: "application/json" });
    if (binding) headers.set(pluginBrowserBindingHeader, binding);
    if (body) {
      if (!binding) throw { status: 401 };
      headers.set("Content-Type", "application/json");
    }
    const response = await fetcher(pluginBrowserPath + path, {
      method: body ? "POST" : "GET",
      headers,
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      signal,
      body: body && JSON.stringify(body),
    });
    if (!response.ok) {
      const { code: wireCode, ...failure } = await gatewayFailure(response);
      const code = pluginReason(wireCode);
      throw code ? { ...failure, code, wireCode } : failure;
    }
    const tag = response.headers.get(pluginBrowserBindingHeader);
    if (!tag || (binding && binding !== tag)) throw { status: 401 };
    let data;
    try { data = apiData(await response.json(), response); }
    catch { throw { invalid: true }; }
    signal?.throwIfAborted();
    if (binding && binding !== tag) throw { status: 401 };
    if (!validate(data)) throw { invalid: true };
    binding = tag;
    return data;
  }
  return {
    currentBinding() {
      if (!binding) throw { status: 401 };
      return binding;
    },
    authorTargets: (signal) => read("/author-targets", signal, list(row => strings(row, ["name", "packageName", "recordId"]) && uuid(row.recordId) && (row.resourceId === null || uuid(row.resourceId)) && (row.highest === null || typeof row.highest === "string") && (row.pendingId === null || uuid(row.pendingId)))),
    target: (name, signal) =>
      read(
        "/submission-target?packageName=" + encodeURIComponent(name),
        signal,
        (row) =>
          row &&
          (row.resourceId === null || uuid(row.resourceId)) &&
          (row.highest === null || typeof row.highest === "string"),
      ),
    intent: (body, signal) =>
      read(
        "/upload-intents",
        signal,
        (row) => uploadState(row) && (row.token === null || /^[A-Za-z0-9_-]{43}$/.test(row.token)),
        body,
      ),
    uploadStatus: (id, signal) =>
      read(intentPath(id), signal, (row) => uploadState(row) && row.id === id && !("token" in row)),
    abandon: (id, signal) =>
      read(
        intentPath(id) + "/abandon",
        signal,
        (row) => uploadState(row) && row.id === id && row.status === "invalid",
        {},
      ),
    catalog: (signal) =>
      read(
        "/catalog",
        signal,
        list((row) => detail(row) && row.current && row.withdrawnAt === null),
      ),
    installed: (signal) => read("/installed", signal, list(receipt)),
    history: (id, signal) =>
      read(
        versionPath(id),
        signal,
        list((row) => metadata(row) && row.resourceId === id && reasons.includes(row.reason)),
      ),
    version: (id, version, signal) =>
      read(
        versionPath(id) + "/" + encodeURIComponent(version),
        signal,
        (row) => detail(row) && row.resourceId === id && row.versionId === version && row.withdrawnAt === null,
      ),
    submissions: (signal) => read("/submissions", signal, list(submission)),
    submission: (id, signal) =>
      read("/submissions/" + encodeURIComponent(id), signal, (row) => submission(row) && row.id === id),
    withdraw: (row, signal) =>
      read(
        "/submissions/" + encodeURIComponent(row.id) + "/withdraw",
        signal,
        (result) => submission(result) && result.id === row.id && result.status === "withdrawn",
        { revision: row.revision },
      ),
  };
}
