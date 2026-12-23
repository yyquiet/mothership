import { ExtensionError } from "../../types";
import { Capabilities, type Bind } from "./capabilities";
import type { Call, Command, Event } from "./protocol";

export const unavailable = () => new ExtensionError(503, "扩展进程不可用", "EXTENSION_WORKER_UNAVAILABLE");
const cancelled = () => new ExtensionError(503, "操作已取消或超时", "EXTENSION_CALL_CANCELLED");
const failed = () => new ExtensionError(502, "扩展执行失败", "EXTENSION_CALL_FAILED");
const busy = () => new ExtensionError(429, "扩展并发调用过多", "EXTENSION_CALL_LIMIT");
// 限制两个方向的并发；不在宿主排队积压请求体或延长已失效的授权。
const maxCalls = 32, maxCallbacks = 16;

type Reply = Extract<Event, { id: string }>;
type Step = IteratorResult<unknown>;

/** 一个进程一张表。子进程不能凭另一个连接的调用 ID 借用身份，也不能指定宿主错误内容。 */
export class Channel {
  readonly workerId = crypto.randomUUID();
  private readonly lifetime = new AbortController();
  readonly signal = this.lifetime.signal;
  private readonly calls = new Map<string, { receive(event: Reply): void; fail(): void }>();
  constructor(
    private readonly send: (message: Command) => void,
    private readonly label: string,
    private readonly callbacks: { pending: number; writes: Set<Promise<unknown>> },
    private readonly graceMs: number,
    private readonly terminate: () => void,
  ) {}

  receive(event: Reply) {
    this.calls.get(event.id)?.receive(event);
  }

  disconnect() {
    for (const call of this.calls.values()) call.fail();
    // 即使浏览器背压使生成器暂停在 yield，也要立即撤销旧连接的流。
    this.lifetime.abort();
  }

  private open(call: Call, signal: AbortSignal, bind?: Bind) {
    if (this.signal.aborted) throw unavailable();
    if (signal.aborted) throw cancelled();
    if (this.calls.size >= maxCalls) throw busy();
    const id = crypto.randomUUID();
    const lifetime = new AbortController();
    const errors = new Map<string, ExtensionError>();
    const streaming = call.kind === "operation" && call.stream;
    // SSE 已在 streamOperation 中周期复核；普通操作和任务在打开模型流时才需要计时器。
    const capabilities = bind && new Capabilities(bind(lifetime.signal), lifetime.signal,
      streaming ? undefined : () => cancel(new ExtensionError(403, "扩展调用权限已失效", "PERMISSION_DENIED")));
    let grace: ReturnType<typeof setTimeout> | undefined;
    const started = performance.now();
    let waiting: ReturnType<typeof Promise.withResolvers<Step>> | undefined;
    let sent = false, lastSeq = 0, logs = 0;
    let terminal: ExtensionError | undefined;
    const log = (level: "info" | "warn" | "error", event: string) => {
      const trace = "requestId" in call ? call.requestId : call.kind === "schedule" ? call.task.runId : id;
      console[level](JSON.stringify({ extension: this.label, kind: call.kind, key: call.key, requestId: trace,
        durationMs: Math.round(performance.now() - started), event }));
    };
    const abort = () => cancel(cancelled());
    const release = () => {
      signal.removeEventListener("abort", abort);
      lifetime.abort();
      capabilities?.close();
      errors.clear();
    };
    const finish = (error?: ExtensionError, value?: unknown) => {
      if (!this.calls.delete(id)) return;
      clearTimeout(grace);
      if (!terminal) {
        release();
        terminal = error;
      }
      if (terminal) {
        log("warn", terminal.code ?? String(terminal.status));
        waiting?.reject(terminal);
      } else waiting?.resolve({ value, done: true });
      waiting = undefined;
    };
    const cancel = (reason: ExtensionError) => {
      if (terminal || !this.calls.has(id)) return;
      // 响应建立后、首次拉取前也可能取消。未通知子进程时无需等待取消回执。
      if (!sent) return finish(reason);
      terminal = reason;
      release();
      // HTTP 立即结束；任务及其下游服务需要等处理器终态或进程退出，避免调度重入。
      if (call.kind !== "schedule" && !(call.kind === "service" && call.actor.kind === "service")) {
        waiting?.reject(reason);
        waiting = undefined;
      }
      grace = setTimeout(() => {
        log("warn", "cancelTimeout");
        this.terminate();
      }, this.graceMs);
      this.send({ type: "cancel", id });
    };
    const capability = async (message: Extract<Event, { type: "cap" }>) => {
      const { seq, method, args } = message;
      if (lifetime.signal.aborted) return;
      try {
        if (!capabilities) throw new ExtensionError(403, "无扩展能力权限", "PERMISSION_DENIED");
        if (this.callbacks.pending >= maxCallbacks) throw busy();
        this.callbacks.pending++;
        // 等待宿主写入流程结束；对象存储回执不明时由独立对象键隔离。模型结算由宿主独立持有。
        const work = capabilities.handle(method, args);
        const mutating = method === "write" || method === "delete" || method === "update";
        if (mutating) this.callbacks.writes.add(work);
        try {
          const value = await work;
          if (!lifetime.signal.aborted) this.send({ type: "reply", id, seq, value });
        } finally {
          if (mutating) this.callbacks.writes.delete(work);
          this.callbacks.pending--;
        }
      } catch (error) {
        if (lifetime.signal.aborted) return;
        // 只允许以本次调用的随机凭证回传宿主已经确认的安全错误。
        // 捕获后继续执行的业务错误不应耗尽并发额度；只保留最近的安全错误。
        if (errors.size >= 32) errors.delete(errors.keys().next().value!);
        const failure = crypto.randomUUID();
        errors.set(failure, error instanceof ExtensionError ? error : failed());
        this.send({ type: "reply", id, seq, failure });
      }
    };
    this.calls.set(id, {
      fail: () => finish(unavailable()),
      receive: event => {
        if (event.type === "log") {
          if (++logs <= 20 && (event.level === "info" || event.level === "warn" || event.level === "error")) log(event.level, "worker");
          return;
        }
        if (terminal) {
          if (event.type === "result" || event.type === "error" || event.type === "end") finish();
          return;
        }
        if (event.type === "cap") {
          if (event.seq !== lastSeq + 1 || typeof event.method !== "string" || !Array.isArray(event.args)) return cancel(failed());
          lastSeq++;
          void capability(event);
        } else if (event.type === "error") finish((event.failure && errors.get(event.failure)) || failed());
        else if (event.type === "result" && !streaming) finish(undefined, event.value);
        else if (event.type === "end" && streaming && waiting) finish();
        else if (event.type === "chunk" && streaming && waiting) {
          waiting.resolve({ value: event.value, done: false });
          waiting = undefined;
        } else cancel(failed());
      },
    });
    signal.addEventListener("abort", abort, { once: true });
    const next = () => {
      if (terminal) return Promise.reject(terminal);
      const step = waiting = Promise.withResolvers<Step>();
      if (sent) this.send({ type: "ack", id });
      else {
        sent = true;
        const { models, rpc, storage, resourceStorage } = capabilities?.access ?? {};
        this.send({ type: "run", id, call, services: rpc?.methods, storage: !!storage,
          transfers: !!storage?.createDownloadTicket, resourceStorage: resourceStorage && ("list" in resourceStorage ? "space" : "file"),
          models: !models ? false : models.stream ? "stream" : "chat" });
      }
      return step.promise;
    };
    return { next, cancel: abort };
  }

  async request(call: Call, signal: AbortSignal, bind?: Bind) {
    return (await this.open(call, signal, bind).next()).value;
  }

  stream(call: Call, signal: AbortSignal, bind: Bind) {
    // 在发送 SSE 响应头前占用调用槽，满载时仍可返回 HTTP 429。
    const stream = this.open(call, signal, bind);
    return (async function* () {
      try {
        while (true) {
          const result = await stream.next();
          if (result.done) return;
          yield result.value;
        }
      } finally { stream.cancel(); }
    })();
  }
}
