import { TypertRemoteService } from "@deepseek-ai/dsh-typert-protocol";
import { AsyncLocalStorage } from "node:async_hooks";
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { createInstaller } from "../plugin-installer.mjs";
import { createLedger, validId } from "../plugin-ledger.mjs";

/** Native Typert service name shared by the Host registration and implementation. */
export const installService = "mothershipPluginInstall";
const errors = new Set([
  "invalid-request",
  "stale-operation",
  "personal-conflict",
  "operation-conflict",
  "native-failed",
  "outcome-unknown",
  "receipt-pending",
  "runtime-unavailable",
  "busy",
  "archive-integrity",
  "reconcile-required",
  "restore-failed",
  "restored",
  "restart-required",
  "version-unavailable",
]);

/** Uses only the instance-scoped runtime credential and fixed catalog routes on the configured platform origin. */
function runtimeClient(signal) {
  async function request(path, body) {
    const origin = process.env.MOTHERSHIP_RESOURCE_ORIGIN,
      token = process.env.MOTHERSHIP_RESOURCE_TOKEN;
    if (!origin || !token) throw Error("runtime-unavailable");
    const response = await fetch(new URL("/api/runtime/plugins" + path, origin), {
      method: body ? "POST" : "GET",
      headers: { Authorization: "Bearer " + token, ...(body && { "content-type": "application/json" }) },
      body: body && JSON.stringify(body),
      credentials: "omit",
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.any([signal, AbortSignal.timeout(60000)]),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw Object.assign(Error("runtime-unavailable"), { status: response.status });
    }
    return response;
  }
  const versionPath = (id, version) => {
    if (!validId(id) || !validId(version)) throw Error("invalid-request");
    return "/catalog/" + id + "/versions/" + version;
  };
  return {
    context: async () => (await request("/context")).json(),
    exact: async (id, version) => (await request(versionPath(id, version))).json(),
    download: (id, version) => request(versionPath(id, version) + "/download"),
    receipt: async (body) => (await request("/receipts", body)).json(),
  };
}

/** A package's native source and its installation link distinguish local reinstallation from the managed instance. */
export class InstallHost extends TypertRemoteService {
  constructor(ctx) {
    super(ctx, installService);
    const lifetime = new AbortController();
    ctx.effect(() => () => lifetime.abort());
    const origin = new AsyncLocalStorage();
    const native = ctx.pluginManager;
    const manager = {
      listBundles: () => native.listBundles(),
      listPlugins: () => native.listPlugins(),
      installBundle: (...args) => origin.run(true, () => native.installBundle(...args)),
      setBundleEnabled: (...args) => origin.run(true, () => native.setBundleEnabled(...args)),
      removeBundle: (...args) => origin.run(true, () => native.removeBundle(...args)),
    };
    this.installer = createInstaller({
      ledger: createLedger(),
      manager,
      runtime: runtimeClient(lifetime.signal),
      fingerprint: async (name) => {
        const stat = await lstat(join(ctx.profileContext.dir, "node_modules", name), { bigint: true });
        return [stat.dev, stat.ino, stat.birthtimeNs].join("/");
      },
    });
    ctx.on("plugin-manager/operation", (event) => {
      if (!origin.getStore()) return this.installer.nativeOperation(event);
    });
  }
  async invoke(input) {
    try {
      let value;
      switch (input?.method) {
        case "install":
          value = await this.installer.install(input);
          break;
        case "resume":
          value = await this.installer.resume(input);
          break;
        case "toggle":
          value = await this.installer.setEnabled(input);
          break;
        case "status":
          value = await this.installer.status(input.resourceId, input.operationId);
          break;
        case "resolve":
          value = await this.installer.resolveManaged(input.name);
          break;
        default:
          return { error: "invalid-request" };
      }
      return { ok: value };
    } catch (error) {
      return {
        error: errors.has(error.code) ? error.code : "operation-failed",
        status: [401, 403, 404, 503].includes(error.status) ? error.status : undefined,
      };
    }
  }
}
