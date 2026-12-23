import { AsyncLocalStorage } from "node:async_hooks";
import type { Activate, Contribution, Invocation, ResourceFile, ResourceStorage } from "@mothership/console-sdk/server";
import type { Boot, Command, Event } from "./protocol";
import { lockWorker } from "./lock";

// 本文件仅作 Bun 子进程入口；不导入宿主、数据库或部署配置。
const send = (event: Event) => process.send!(event);
const invocation = new AsyncLocalStorage<string>();
let api: Contribution<ResourceFile | ResourceStorage>;
let installationId: string;
const active = new Map<string, Execution>();

// 任意日志参数均可能包含密钥，只报告级别，调用、耗时等元数据由宿主补齐。
for (const level of ["info", "warn", "error", "log", "debug"] as const) {
  console[level] = () => send({ type: "log", id: invocation.getStore() ?? "", level: level === "warn" || level === "error" ? level : "info" });
}

class RemoteError extends Error {
  constructor(readonly token: string) { super("宿主能力调用失败"); }
}

/** 每次操作单独关联回调。消费者请求下一段之前，不继续拉取模型或执行生成器。 */
class Execution {
  readonly controller = new AbortController();
  readonly done = Promise.withResolvers<void>();
  private seq = 0;
  readonly pending = new Map<number, ReturnType<typeof Promise.withResolvers<unknown>>>();
  resume?: () => void;

  constructor(readonly id: string) {}

  async request<T>(method: string, ...args: unknown[]): Promise<T> {
    this.controller.signal.throwIfAborted();
    const seq = ++this.seq;
    const pending = Promise.withResolvers<unknown>();
    this.pending.set(seq, pending);
    try {
      send({ type: "cap", id: this.id, seq, method, args });
      return await pending.promise as T;
    } finally { this.pending.delete(seq); }
  }

  stop() {
    this.controller.abort();
    this.resume?.();
    for (const pending of this.pending.values()) pending.reject(this.controller.signal.reason);
    this.pending.clear();
  }

  async run(message: Extract<Command, { type: "run" }>) {
    const { call, storage, models } = message;
    const { id, controller: { signal } } = this;
    const request = this.request.bind(this);
    const files: Invocation["storage"] = storage ? {
      read: path => request("read", path), readBytes: path => request("readBytes", path),
      exists: path => request("exists", path), list: (dir = "") => request("list", dir),
      write: (path, data) => request("write", path, data), delete: path => request("delete", path),
      ...(message.transfers && {
        stat: path => request("stat", path),
        createUploadTicket: (path, size) => request("upload", path, size),
        createDownloadTicket: path => request("download", path),
      }),
    } : undefined;
    const chat: Invocation["models"] = models ? {
      chat: input => request("chat", input),
      stream: models === "stream" ? async function* (input) {
        const stream = await request<string>("stream", input);
        try {
          while (true) {
            const part = await request<{ content: string } | null>("next", stream);
            if (part === null) return;
            yield part;
          }
        } finally { if (!signal.aborted) await request("return", stream); }
      } : undefined,
    } : undefined;
    const services: Invocation["services"] = Object.create(null);
    for (const [alias, methods] of Object.entries(message.services ?? {})) {
      const proxy = services[alias] = Object.create(null);
      for (const method of methods) proxy[method] = (input: unknown, options?: { timeoutMs?: number }) =>
        request("service", alias, method, input, options?.timeoutMs);
    }
    const capabilities = { signal, services, storage: files, models: chat,
      secrets: { get: (name: string) => request<string | undefined>("secret", name) } };
    const read: Invocation["config"]["read"] = () => request("config");
    try {
      if (call.kind === "service") {
        const value = await api.services![call.key][call.method]({ input: call.input, signal, services, actor: Object.freeze(call.actor) });
        send({ type: "result", id, value });
      } else if (call.kind === "resource") {
        let storage: ResourceFile | ResourceStorage | undefined;
        if (message.resourceStorage === "space") storage = {
          list: (dir = "") => request("list", dir),
          read: path => request("read", path), readBytes: path => request("readBytes", path),
          stat: path => request("stat", path), createDownloadTicket: path => request("download", path),
        } satisfies ResourceStorage;
        else if (message.resourceStorage === "file") storage = {
          read: () => request("read"), readBytes: () => request("readBytes"),
          stat: () => request("stat"), createDownloadTicket: () => request("download"),
        } satisfies ResourceFile;
        const value = await api.resources![call.key]({ definition: call.definition, input: call.input, signal,
          ...(storage && { storage }) });
        send({ type: "result", id, value });
      } else if (call.kind === "schedule") {
        await api.schedules![call.key]({ ...capabilities, ...call.task, installationId, scheduleKey: call.key, config: { read } });
        send({ type: "result", id, value: undefined });
      } else {
        const result = await api.handlers![call.key]({ ...capabilities, actor: Object.freeze(call.actor), input: call.input,
          config: { read, update: (revision, patch) => request("update", revision, patch) } });
        if (!call.stream) send({ type: "result", id, value: result });
        else {
          const source = result as AsyncIterable<unknown>;
          if (!source?.[Symbol.asyncIterator]) throw new Error();
          for await (const value of source) {
            signal.throwIfAborted();
            const ack = Promise.withResolvers<void>();
            this.resume = ack.resolve;
            send({ type: "chunk", id, value });
            await ack.promise;
            this.resume = undefined;
            signal.throwIfAborted();
          }
          send({ type: "end", id });
        }
      }
    } catch (error) {
      send({ type: "error", id, failure: error instanceof RemoteError ? error.token : undefined });
    } finally {
      active.delete(id);
      this.stop();
      this.done.resolve();
    }
  }
}

async function boot(message: Boot) {
  try {
    installationId = message.installationId;
    lockWorker(installationId);
    const mod: { activate: (context: Parameters<Activate>[0]) => typeof api | Promise<typeof api> } =
      await import("data:text/javascript;base64," + Buffer.from(message.source).toString("base64"));
    api = await mod.activate({ installationId });
    if (!api || typeof api !== "object") throw new Error();
    for (const kind of ["handlers", "resources", "schedules"] as const) {
      const handlers = api[kind] ?? {};
      if (Object.keys(handlers).length !== message[kind].length ||
        !message[kind].every(key => Object.hasOwn(handlers, key) && typeof handlers[key] === "function")) throw new Error();
    }
    const exposed = api.services ?? {};
    if (Object.keys(exposed).length !== Object.keys(message.services ?? {}).length) throw new Error();
    for (const [alias, methods] of Object.entries(message.services ?? {})) {
      const table = exposed[alias];
      if (!Object.hasOwn(exposed, alias) || Object.keys(table).length !== methods.length ||
          !methods.every(key => Object.hasOwn(table, key) && typeof table[key] === "function")) throw new Error();
    }
    send({ type: "ready" });
  } catch { send({ type: "invalid" }); }
}

async function shutdown() {
  const pending = Array.from(active.values(), execution => {
    execution.stop();
    return execution.done.promise;
  });
  // 处理器的 finally 与 dispose 共用宿主给出的退出期限，不额外延长 5 秒。
  await Promise.all(pending);
  try { await api?.dispose?.(); } catch { send({ type: "cleanupFailed" }); }
  process.exit(0);
}

process.on("disconnect", () => process.exit(1));
process.on("message", (message: Command) => {
  switch (message.type) {
    case "boot": return void boot(message.boot);
    case "shutdown": return void shutdown();
    case "ping": return send({ type: "pong", nonce: message.nonce });
    case "run": {
      const execution = new Execution(message.id);
      active.set(message.id, execution);
      return void invocation.run(message.id, () => execution.run(message));
    }
    case "cancel": return active.get(message.id)?.stop();
    case "ack": return active.get(message.id)?.resume?.();
    case "reply": {
      const pending = active.get(message.id)?.pending.get(message.seq);
      if (message.failure) pending?.reject(new RemoteError(message.failure));
      else pending?.resolve(message.value);
    }
  }
});
