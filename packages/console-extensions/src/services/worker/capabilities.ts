import type { ChatInput, Invocation, ResourceFile, ResourceStorage } from "@mothership/console-sdk/server";
import { ExtensionError } from "../../types";

/** 只存在宿主内存中，整个授权范围由请求创建者决定。每个调用独享流句柄和撤销信号。 */
export type Access = Pick<Invocation, "storage" | "models"> & {
  resourceStorage?: ResourceFile | ResourceStorage;
  secrets?: Invocation["secrets"];
  config?: Pick<Invocation["config"], "read"> & Partial<Pick<Invocation["config"], "update">>;
  rpc?: { methods: Record<string, string[]>; call(alias: string, method: string, input: unknown, timeout?: number): Promise<Record<string, unknown>> };
  authorize(): Promise<void>;
  denied?(code: string): Promise<void>;
};
export type Bind = (signal: AbortSignal) => Access;

const denied = () => new ExtensionError(403, "无扩展能力权限", "PERMISSION_DENIED");

export class Capabilities {
  private readonly streams = new Map<string, { iterator: AsyncIterator<{ content: string }>; reading: boolean; first: boolean }>();
  private monitor?: ReturnType<typeof setInterval>;

  constructor(readonly access: Access, private readonly signal: AbortSignal, private readonly revoke?: () => void) {}

  // 同一次调用中的多个模型流共用一次复核，不按文本增量重复查会话、成员和安装。
  private watch() {
    const revoke = this.revoke;
    if (!revoke || this.monitor) return;
    let checking = false;
    this.monitor = setInterval(async () => {
      if (checking) return;
      checking = true;
      try { await this.access.authorize(); } catch { revoke(); } finally { checking = false; }
    }, 4000);
  }

  private async pull(id: string, end: boolean) {
    const stream = this.streams.get(id);
    if (!stream || stream.reading) throw denied();
    if (end) {
      this.streams.delete(id);
      if (!this.streams.size) {
        clearInterval(this.monitor);
        this.monitor = undefined;
      }
      await stream.iterator.return?.();
      return;
    }
    stream.reading = true;
    try {
      // 惰性迭代器首次推进才真正发起计费请求。等待首段期间仍可能撤权，返回后还要复核。
      if (stream.first) {
        await this.access.authorize();
        this.signal.throwIfAborted();
      }
      const chunk = await stream.iterator.next();
      if (stream.first || chunk.done) await this.access.authorize();
      this.signal.throwIfAborted();
      stream.first = false;
      return chunk.done ? null : chunk.value;
    } finally { stream.reading = false; }
  }

  async handle(method: string, args: unknown[]) {
    try { return await this.dispatch(method, args); }
    catch (error) {
      // Worker 可以捕获宿主拒绝后正常返回；审计不能依赖顶层调用的结果。
      if (error instanceof ExtensionError && (error.status === 401 || error.status === 403 ||
        error.code === "EXTENSION_MODEL_FAILED" || error.code === "EXTENSION_SERVICE_UNAVAILABLE")) {
        try { await this.access.denied?.(error.code); }
        catch { console.warn("[extension] Denial callback failed", error.code); }
      }
      throw error;
    }
  }

  private async dispatch(method: string, args: unknown[]) {
    const { storage, config, secrets, models, authorize } = this.access;
    this.signal.throwIfAborted();
    // 流句柄仅在本调用内有效。归还句柄是清理，不应因撤权而被拒绝。
    if (args.length === 1 && typeof args[0] === "string" && (method === "next" || method === "return"))
      return this.pull(args[0], method === "return");
    await authorize();
    this.signal.throwIfAborted();
    // 不用反射分派，拒绝夹带身份、模型路由、空间名或任意属性访问。
    const [first, second] = args;
    if (method === "service" && this.access.rpc && args.length === 4 && typeof first === "string" && typeof second === "string" &&
        (args[3] === undefined || (typeof args[3] === "number" && Number.isSafeInteger(args[3]) && args[3] > 0 && args[3] <= 3600000)))
      return this.access.rpc.call(first, second, args[2], args[3]);
    const resource = this.access.resourceStorage;
    if (resource && !("list" in resource)) {
      if (args.length !== 0) throw denied();
      switch (method) {
        case "read": return resource.read();
        case "readBytes": return resource.readBytes();
        case "stat": return resource.stat();
        case "download": return resource.createDownloadTicket();
        default: throw denied();
      }
    }
    if (args.length === 0 && method === "config" && config) return config.read();
    if (args.length === 2) {
      if (method === "update" && config?.update && typeof first === "number" && Number.isSafeInteger(first) && first >= 0 &&
        second && typeof second === "object" && Object.getPrototypeOf(second) === Object.prototype)
        return config.update(first, second as Record<string, unknown>);
      if (method === "upload" && storage?.createUploadTicket && typeof first === "string" && typeof second === "number")
        return storage.createUploadTicket(first, second);
      if (method === "write" && storage && typeof first === "string" && (typeof second === "string" || second instanceof Uint8Array))
        return storage.write(first, second);
    }
    if (args.length !== 1) throw denied();
    // 模型参数在 modelAccess 中按严格契约重新解析；网关仅接收解析结果。
    if (models && method === "chat") return models.chat(first as ChatInput);
    if (models?.stream && method === "stream") {
      if (this.streams.size >= 4) throw new ExtensionError(429, "并行模型流过多", "EXTENSION_MODEL_STREAM_LIMIT");
      const id = crypto.randomUUID();
      this.streams.set(id, { iterator: models.stream(first as ChatInput)[Symbol.asyncIterator](), reading: false, first: true });
      this.watch();
      return id;
    }
    if (typeof first !== "string") throw denied();
    if (method === "secret" && secrets) return secrets.get(first);
    if (method === "exists" && storage) return storage.exists(first);
    if (method === "delete" && storage) return storage.delete(first);
    // 只合并安全的读操作；即使 Worker 伪造 IPC 消息，也不能用资源代理申请上传、写入或删除。
    const readable = resource ?? storage;
    if (!readable) throw denied();
    if (method === "stat" && readable.stat) return readable.stat(first);
    if (method === "download" && readable.createDownloadTicket) return readable.createDownloadTicket(first);
    switch (method) {
      case "read": return readable.read(first);
      case "readBytes": return readable.readBytes(first);
      case "list": return readable.list(first);
      default: throw denied();
    }
  }

  close() {
    clearInterval(this.monitor);
    // 模型请求的计费和临时密钥回收由宿主独立跟踪，不随 IPC 交付终止。
    for (const { iterator } of this.streams.values()) void iterator.return?.().catch(() => {});
    this.streams.clear();
  }
}
