import { createHash } from "node:crypto";
import { workspaceDenial, startPolicySync } from "../plugin-policy.mjs";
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

/** Accesses fixed runtime routes using the bound Host credential and caller lifetime. */
export function runtimeClient(signal) {
  async function request(path, body, requestSignal = signal) {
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
      signal: AbortSignal.any([signal, requestSignal, AbortSignal.timeout(60000)]),
    });
    if (!response.ok) {
      if (response.status === 404 && /^\/catalog\/[^/]+\/versions\/[^/]+$/.test(path)) {
        const json = response.headers.get("content-type")?.split(";")[0].trim() === "application/json";
        const code = json && (await response.json().catch(() => null))?.code;
        if (code === "version-unavailable") throw Object.assign(Error(code), { code, status: 404 });
        if (!response.bodyUsed) await response.body?.cancel();
        throw Object.assign(Error("runtime-unavailable"), { status: 503 });
      }
      const denied = await workspaceDenial(response);
      if (!response.bodyUsed) await response.body?.cancel();
      if (denied)
        throw Object.assign(Error("workspace-denied"), {
          code: "workspace-denied",
          status: 403,
          binding: denied.binding,
        });
      throw Object.assign(Error("runtime-unavailable"), { status: response.status });
    }
    return response;
  }
  const versionPath = (id, version) => {
    if (!validId(id) || !validId(version)) throw Error("invalid-request");
    return "/catalog/" + id + "/versions/" + version;
  };
  return {
    // A local fingerprint associates prior verified scope with this credential across an offline restart.
    binding:
      process.env.MOTHERSHIP_RESOURCE_TOKEN &&
      createHash("sha256")
        .update(JSON.stringify([process.env.MOTHERSHIP_RESOURCE_ORIGIN, process.env.MOTHERSHIP_RESOURCE_TOKEN]))
        .digest("hex"),
    instanceId: process.env.MOTHERSHIP_RESOURCE_TOKEN?.split(".")[0],
    policy: async (body) => (await request("/policy", body)).json(),
    limits: async () => (await request("/limits")).json(),
    context: async () => (await request("/context")).json(),
    exact: async (id, version) => (await request(versionPath(id, version))).json(),
    download: (id, version) => request(versionPath(id, version) + "/download"),
    receipt: async (body, requestSignal) => (await request("/receipts", body, requestSignal)).json(),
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
    const wake = startPolicySync((signal) => this.installer.syncPolicy(signal), lifetime.signal);
    ctx.on("plugin-manager/operation", async (event) => {
      if (origin.getStore()) return;
      await this.installer.nativeOperation(event);
      if (event.phase === "settled") void wake();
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
        case "observations":
          value = await this.installer.observations();
          break;
        case "inventory":
          value = await this.installer.inventory();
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
        ...(error.terminal === true && { terminal: true }),
        status: [401, 403, 404, 503].includes(error.status) ? error.status : undefined,
      };
    }
  }
}
