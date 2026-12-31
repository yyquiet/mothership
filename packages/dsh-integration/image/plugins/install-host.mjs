import { installReasons, reasonKey } from "./failures.mjs";
import { runtimeClient } from "./runtime.mjs";
import { startPolicySync } from "../plugin-policy.mjs";
import { TypertRemoteService } from "@deepseek-ai/dsh-typert-protocol";
import { AsyncLocalStorage } from "node:async_hooks";
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { createInstaller } from "../plugin-installer.mjs";
import { createLedger } from "../plugin-ledger.mjs";
import { guardNative } from "./native-policy.mjs";

/** Native Typert service name shared by the Host registration and implementation. */
export const installService = "mothershipPluginInstall";

/** A package's native source and its installation link distinguish local reinstallation from the managed instance. */
export class InstallHost extends TypertRemoteService {
  constructor(ctx) {
    super(ctx, installService);
    const lifetime = new AbortController();
    ctx.effect(() => () => lifetime.abort());
    const origin = new AsyncLocalStorage();
    const native = ctx.pluginManager;
    // 在注册只读适配前捕获原生方法。仅安装器可以在持锁并复核授权后执行内部变更。
    const managed = method => (...args) => origin.run(true, () => method.call(native, ...args));
    const manager = {
      listBundles: native.listBundles.bind(native),
      listPlugins: native.listPlugins.bind(native),
      installBundle: managed(native.installBundle),
      setBundleEnabled: managed(native.setBundleEnabled),
      removeBundle: managed(native.removeBundle),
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
    ctx.effect(() => guardNative(native, this.installer, origin, ctx.profileContext));
    const wake = startPolicySync(async signal => {
      // 只换待确认版本时不会发生原生写入，主动通知已打开的工作台重新读取。
      if (await this.installer.syncPolicy(signal) && !signal.aborted)
        ctx.emit("plugin-manager/changed", { reason: "bundle" });
    }, lifetime.signal);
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
        case "uninstall":
          value = await this.installer.uninstall(input);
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
        case "pendingRestarts":
          value = await this.installer.pendingRestarts();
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
        error: reasonKey(installReasons, error?.code) ? error.code : "operation-failed",
        ...(error?.terminal === true && { terminal: true }),
        status: [401, 403, 404, 503].includes(error?.status) ? error.status : undefined,
      };
    }
  }
}
