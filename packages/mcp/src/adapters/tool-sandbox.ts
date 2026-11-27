import { readMcpJson } from "./json";
import { randomBytes } from "node:crypto";
import { ClusterError, type ToolSandboxAllocation, type ToolSandboxRuntime } from "@mothership/sandboxes";
import type { McpProcessReport } from "../../contracts";
import type { McpConfig } from "../definition";
import type { createMcpRepository } from "../repositories/mcp";

const runnerUrl = new URL("http://mcp-runner.invalid/mcp");
const port = 3081;
const leaseHeartbeatMs = 120_000;
const terminal = new Set(["failed", "expired", "released", "releasing"]);

/** Gives each probe or runtime session an independent, recoverable tool sandbox. */
export function createMcpSandboxLeases(runtime: ToolSandboxRuntime | undefined, repo: ReturnType<typeof createMcpRepository>) {
  const active = new Set<string>(), releasing = new Map<string, Promise<void>>();
  const until = () => new Date(Date.now() + leaseHeartbeatMs);
  const reap = (id: string) => {
    const pending = releasing.get(id);
    if (pending) return pending;
    const work = (async () => {
      if (await runtime?.remove(id)) await repo.removeLease(id);
    })().catch(() => undefined).finally(() => releasing.delete(id));
    releasing.set(id, work);
    return work;
  };

  const release = async (id: string) => {
    if (!active.delete(id)) return;
    await repo.requestRelease(id).catch(() => undefined);
    await reap(id);
  };

  return {
    async open(config: Extract<McpConfig, { transport: "stdio" }>, signal: AbortSignal, onDiagnostics?: (report: McpProcessReport) => void) {
      if (!runtime) throw new Error("Tool sandbox unavailable");
      const id = crypto.randomUUID(), key = randomBytes(32).toString("base64url");
      const input = { id, image: config.image, entrypoint: ["node", "/opt/mothership/mcp-runner.mjs"], environment: {
        MOTHERSHIP_MCP_CONFIG: Buffer.from(JSON.stringify({ command: config.command, args: config.args, env: config.env })).toString("base64"),
        MOTHERSHIP_MCP_RUNNER_KEY: key,
      } };
      await repo.addLease(id, until());
      active.add(id);
      try {
        let allocation: ToolSandboxAllocation | null = null;
        let launches = 0;
        while (!allocation || allocation.state !== "active") {
          signal.throwIfAborted();
          if (!allocation && launches < 2) {
            launches++;
            try { allocation = await runtime.launch(input); }
            catch (error) { if (error instanceof ClusterError && error.definitive) throw error; }
          }
          if (allocation && terminal.has(allocation.state)) throw new Error("Tool sandbox startup failed");
          if (allocation?.state === "active") break;
          await Bun.sleep(400);
          allocation = await runtime.get(id).catch(() => null);
          if (!allocation && launches >= 2) throw new Error("Tool sandbox allocation is unavailable");
        }
        const target = allocation;
        const forward = (path: string, init?: RequestInit) => {
          const headers = new Headers(init?.headers);
          headers.set("X-Mothership-Runner-Key", key);
          return runtime.forward(target, {
            port, path, method: init?.method ?? "GET", headers, signal: init?.signal, body: init?.body,
          });
        };
        const report = async () => {
          if (!onDiagnostics) return;
          const response = await forward("/diagnostics", { signal: AbortSignal.timeout(2000) }).catch(() => null);
          if (!response?.ok) return;
          const data = await readMcpJson(response, 4096).catch(() => null);
          if (!data || typeof data !== "object" || !("stderr" in data) || !Array.isArray(data.stderr)) return;
          const allowed = new Set(["认证失败", "找不到文件或命令", "请求超时", "进程产生错误输出"]);
          onDiagnostics({ exitCode: "exitCode" in data && typeof data.exitCode === "number" && Number.isSafeInteger(data.exitCode) ? data.exitCode : null,
            stderr: data.stderr.slice(-8).map((item: unknown) => typeof item === "string" && allowed.has(item) ? item : "进程产生错误输出") });
        };
        while (true) {
          signal.throwIfAborted();
          const deadline = AbortSignal.any([signal, AbortSignal.timeout(3000)]);
          const response = await forward("/health", { signal: deadline }).catch(() => null);
          if (response?.status === 204) break;
          await response?.body?.cancel().catch(() => undefined);
          if (response?.status === 424) { await report(); throw new Error("Tool sandbox process failed to start"); }
          await Bun.sleep(350);
        }
        const request = (_url: string | URL | Request, init?: RequestInit) => forward(runnerUrl.pathname, init);
        return { url: runnerUrl, request, expiresAt: target.expiresAt, close: async () => { try { await report(); } finally { await release(id); } } };
      } catch (error) {
        await release(id);
        throw error;
      }
    },
    /** Refreshes local ownership and retries releases, including abandoned leases from other processes. */
    async reconcile() {
      if (!runtime) return;
      if (active.size) await repo.extendLeases([...active], until());
      const due = await repo.dueLeases(new Date());
      for (let index = 0; index < due.length; index += 8)
        await Promise.all(due.slice(index, index + 8).filter(({ id }) => !active.has(id)).map(({ id }) => reap(id)));
    },
    async close() {
      await Promise.all([...active].map(release));
    },
  };
}
