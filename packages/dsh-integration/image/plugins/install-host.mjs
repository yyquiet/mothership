import { runtimeClient } from "./runtime.mjs";
import { startPolicySync } from "../plugin-policy.mjs";
import { TypertRemoteService } from "@deepseek-ai/dsh-typert-protocol";
import { AsyncLocalStorage } from "node:async_hooks";
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { createInstaller } from "../plugin-installer.mjs";
import { createLedger } from "../plugin-ledger.mjs";

/** Native Typert service name shared by the Host registration and implementation. */
export const installService = "mothershipPluginInstall";
const errors = new Set([
  "invalid-request",
  "stale-operation",
  "personal-conflict",
  "local-changed",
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
