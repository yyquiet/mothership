import { can } from "@mothership/authorization";
import { contractVersion } from "@mothership/console-sdk";
import type { Actor } from "@mothership/identity";
import { z } from "zod";
import type { RuntimeCleanup, Summary } from "../../contracts";
import { themeRepository } from "../repositories/themes";
import type { installations } from "../repositories/installations";
import { ExtensionError, type Dependencies } from "../types";

const confirmation = z.strictObject({ bootId: z.uuid(), requestId: z.uuid(), snapshot: z.string().regex(/^[a-f0-9]{64}$/) });
const conflict = () => new ExtensionError(409, "控制台或扩展状态已变化，请刷新后重新确认", "EXTENSION_RESTART_CONFLICT");
const unknownImpact = { resources: null, versions: null, references: null, grants: null };

/** One gate per host. Other deployment topologies never receive a process-exit callback. */
export function management(deps: Dependencies, repo: ReturnType<typeof installations>,
  health: (id: string) => Summary["items"][number]["worker"], cleanup: (id: string) => RuntimeCleanup | undefined,
  activeBindings: () => { revision: number; failures: string[]; pendingProviders(): Promise<{ revision: number; providers: Map<string, string> }> }) {
  const bootId = crypto.randomUUID();
  const themeStats = themeRepository(deps.db);
  let pending = false,
    writers = 0;
  const models = new Set<Promise<unknown>>();
  async function checkImpact(actor: Actor, id: string) {
    if (!deps.impact) return;
    const row = (await repo.list()).find((entry) => entry.id === id);
    if (!row?.history.some((h) => h.manifest.resources.length)) return;
    const result = await deps.impact(actor, id).catch(() => unknownImpact);
    if (result.resources === null || result.references === null)
      throw new ExtensionError(409, "无法核实关联资源和 Agent 引用，暂不能执行此操作", "EXTENSION_IMPACT_UNAVAILABLE");
  }
  async function summary(actor: Actor): Promise<Summary> {
    const items: Summary["items"] = await repo.list();
    // Keep the recovery UI available if a dependent module cannot supply impact information.
    for (const item of items) {
      if (item.running) item.worker = health(item.id);
      if (item.runtimeCleanup) item.runtimeCleanup = cleanup(item.id) ?? item.runtimeCleanup;
      item.canConfigure = !!item.generation && !!item.desired && can(actor, "extension.read") && can(actor, "extension.configure");
      if (deps.impact && item.history.some((h) => h.manifest.resources.length)) {
        const impact = await deps.impact(actor, item.id).catch(() => unknownImpact);
        item.impact = impact.resources === null || impact.references === null
          ? { ...impact, failure: { code: "EXTENSION_IMPACT_INCOMPLETE", message: "无法核实完整影响，请检查权限和服务状态" } }
          : impact;
      }
    }
    const state = items.map(
      ({ id, revision, configRevision, desired, running, uninstalled, cleanupPending, runtimeCleanup, bindings, impact }) => [
        id,
        revision,
        configRevision,
        desired,
        running,
        uninstalled,
        cleanupPending,
        runtimeCleanup,
        bindings,
        impact?.resources,
        impact?.references,
      ],
    );
    const active = activeBindings();
    // 诊断目标和重启快照共用一次读取，不能将并发保存后的提供方配上旧修订。
    const pendingBindings = items.some(i => i.failure?.code === "EXTENSION_SERVICE_REQUIRED") ? await active.pendingProviders() : undefined;
    const revision = pendingBindings?.revision ?? (await repo.bindings.state()).revision;
    if (pendingBindings && revision !== active.revision) {
      for (const item of items) if (item.failure?.code === "EXTENSION_SERVICE_REQUIRED") item.pendingProvider = pendingBindings.providers.get(item.id);
    }
    const snapshot = new Bun.CryptoHasher("sha256").update(JSON.stringify([revision, state])).digest("hex");
    return {
      items,
      contractVersion,
      serviceChanges: revision !== active.revision,
      serviceRevision: revision,
      serviceFailures: active.failures,
      storage: !!deps.objectStore,
      safe: !!deps.safe,
      builtins: deps.builtins?.() ?? [],
      hasDirectory: items.some((item) => item.history.some((h) => h.digest === item.running && h.manifest.directory)),
      restart: {
        bootId,
        snapshot,
        pending,
        mode: !can(actor, "extension.restart") ? "denied" : deps.restart && !deps.safe ? "automatic" : "manual",
      },
    };
  }
  return {
    summary,
    async themeImpact(id: string) {
      const impact = await themeStats.impact(id);
      if (impact === undefined) throw new ExtensionError(409, "Extension state changed. Refresh and retry.", "EXTENSION_STATE_CHANGED");
      // A bounded read returns null when usage cannot be verified, never zero.
      return impact;
    },
    checkImpact,
    // 返回 Response 不表示流已结束；只有交付结束或被取消才允许受控重启。
    trackStream(signal: AbortSignal) {
      if (pending) throw conflict();
      signal.throwIfAborted();
      writers++;
      signal.addEventListener("abort", () => { writers--; }, { once: true });
    },
    // 两条入口在请求上游前同步登记；取消交付不会提前释放结算与凭据清理。
    retain(work: Promise<unknown>) {
      if (pending) throw conflict();
      models.add(work);
      const release = () => { models.delete(work); };
      void work.then(release, release);
    },
    async drainModels() {
      pending = true;
      await Promise.allSettled(models);
    },
    async write<T>(fn: () => Promise<T>) {
      if (pending) throw conflict();
      writers++;
      try {
        return await fn();
      } finally {
        writers--;
      }
    },
    async restart(actor: Actor, body: unknown) {
      if (!can(actor, "extension.restart")) throw new ExtensionError(403, "没有重启权限", "PERMISSION_DENIED");
      const input = confirmation.safeParse(body);
      if (!input.success) throw new ExtensionError(422, "无效的重启确认", "EXTENSION_RESTART_INVALID");
      const restart = deps.restart;
      if (!restart || deps.safe) throw new ExtensionError(409, "此部署需要手动重启", "EXTENSION_MANUAL_RESTART_REQUIRED");
      if (input.data.bootId !== bootId || pending || writers || models.size) throw conflict();
      pending = true;
      try {
        const current = await summary(actor);
        if (input.data.snapshot !== current.restart.snapshot) throw conflict();
        for (const row of current.items) {
          if (row.running !== row.desired && row.impact && (row.impact.resources === null || row.impact.references === null))
            throw new ExtensionError(409, "无法核实变更影响，请检查权限和服务状态", "EXTENSION_RESTART_IMPACT_UNAVAILABLE");
        }
        await repo.auditRestart(actor.userId, input.data.requestId);
        // Return acceptance before the host drains the HTTP listener.
        setTimeout(restart, 250);
        return { requestId: input.data.requestId, bootId };
      } catch (error) {
        pending = false;
        throw error;
      }
    },
  };
}
