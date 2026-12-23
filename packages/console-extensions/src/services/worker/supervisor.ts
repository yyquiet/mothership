import { ExtensionError } from "../../types";
import { Channel, unavailable } from "./channel";
import type { Boot, Command, Event } from "./protocol";

const defaults = { startup: 10_000, heartbeat: 5_000, shutdown: 5_000, window: 300_000, delays: [1000, 3000, 10_000] };
const invalid = () => new ExtensionError(422, "激活失败，请检查服务端入口和处理器声明", "EXTENSION_ACTIVATION_FAILED");

/** 一个已核验的安装版本独占进程。恢复只使用原始入口，不重读期望版本、不重放调用。 */
export class ExtensionWorker {
  private connection?: { channel: Channel; stop(): Promise<void> };
  private state: "starting" | "running" | "recovering" | "tripped" | "stopped" = "starting";
  private attempts: number[] = [];
  // 旧进程退出后，已经提交给宿主的异步工作仍占用本安装的额度。
  private readonly callbacks = { pending: 0, writes: new Set<Promise<unknown>>() };
  private retryTimer?: ReturnType<typeof setTimeout>;

  private transition = Promise.resolve();

  constructor(private readonly boot: Boot, private readonly label: string,
    private readonly canRecover: () => Promise<boolean>, private readonly policy = defaults) {}

  // 单控制层实例内，同一安装的停用提交与重新激活互斥。不要在等待进程握手时持有数据库连接。
  exclusive<T>(action: () => Promise<T>) {
    const result = this.transition.then(action);
    this.transition = result.then(() => {}, () => {});
    return result;
  }

  get health() { return this.state === "starting" || this.state === "stopped" ? undefined : this.state; }

  get channel() {
    if (this.state !== "running" || !this.connection) throw unavailable();
    return this.connection.channel;
  }

  async start() {
    try { await this.launch(); }
    catch (error) {
      await this.close();
      throw error instanceof ExtensionError ? error : invalid();
    }
  }

  retry(audit: () => Promise<void>) {
    return this.exclusive(async () => {
      if (this.state !== "tripped" || !await this.canRecover()) throw new ExtensionError(409, "扩展状态已变化", "EXTENSION_STATE_CHANGED");
      await audit();
      if (this.state !== "tripped") throw unavailable();
      this.attempts = [];
      this.state = "recovering";
      try { await this.launch(); }
      catch {
        this.recover();
        throw unavailable();
      }
    });
  }

  async drainWrites() {
    await Promise.allSettled(this.callbacks.writes);
  }

  async close() {
    this.state = "stopped";
    clearTimeout(this.retryTimer);
    await this.connection?.stop();
  }

  private recover() {
    if (this.state === "stopped") return;
    const now = performance.now();
    this.attempts = this.attempts.filter(at => now - at < this.policy.window);
    const delay = this.policy.delays[this.attempts.length];
    this.state = delay === undefined ? "tripped" : "recovering";
    console.warn("[extension]", this.label, this.state);
    if (delay === undefined) return;
    this.retryTimer = setTimeout(() => {
      void this.exclusive(async () => {
        if (this.state !== "recovering") return;
        this.attempts.push(performance.now());
        const allowed = await this.canRecover();
        if (this.state !== "recovering") return;
        if (!allowed) {
          this.state = "tripped";
          return;
        }
        await this.launch();
      }).catch(() => this.recover());
    }, delay);
  }

  private async launch() {
    if (this.callbacks.writes.size) throw unavailable();
    const ready = Promise.withResolvers<void>();
    let started = false, stopping = false, lost = false;
    let ping = 0, pong = 0;
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    let force: ReturnType<typeof setTimeout> | undefined;
    const fail = (error: ExtensionError) => {
      if (lost) return;
      lost = true;
      clearInterval(heartbeat);
      // SIGKILL 发出不代表已经退出；任务执行槽只能由 exited 释放。
      if (!started) ready.reject(error);
      if (started && !stopping) this.state = "recovering";
      if (proc.exitCode === null && proc.signalCode === null) proc.kill("SIGKILL");
    };
    const send = (message: Command) => {
      if (lost) return;
      try { proc.send(message); } catch { fail(unavailable()); }
    };
    const channel = new Channel(send, this.label, this.callbacks, this.policy.shutdown, () => fail(unavailable()));
    const receive = (event: Event) => {
      if (lost || this.connection?.channel.workerId !== channel.workerId || !event || typeof event !== "object") return;
      if (event.type === "cleanupFailed") console.warn("[extension]", this.label, "cleanupFailed");
      if (stopping) return;
      if (!started) {
        if (event.type === "invalid") return fail(invalid());
        if (event.type !== "ready") return;
        started = true;
        this.state = "running";
        heartbeat = setInterval(() => {
          if (ping - pong >= 3) return fail(unavailable());
          send({ type: "ping", nonce: ++ping });
        }, this.policy.heartbeat);
        send({ type: "ping", nonce: ++ping });
        ready.resolve();
      } else if (event.type === "pong" && event.nonce === ping) pong = ping;
      else if ("id" in event && typeof event.id === "string") channel.receive(event);
    };
    // 明确覆盖环境并禁止 Bun 自动加载 .env；独立进程不是文件系统或网络沙箱。
    const proc = Bun.spawn([process.execPath, "--no-env-file", import.meta.dir + "/entry.ts"], {
      env: { NODE_ENV: "production" }, stdin: "ignore", stdout: "ignore", stderr: "ignore",
      serialization: "advanced", ipc: receive,
      onDisconnect: () => { if (!stopping) fail(started ? unavailable() : invalid()); },
    });
    const timeout = setTimeout(() => fail(new ExtensionError(503, "激活失败，扩展进程启动超时", "EXTENSION_ACTIVATION_TIMEOUT")), this.policy.startup);
    const exited = proc.exited.then(() => {
      // IPC 断开可能晚于进程退出。旧连接不能再覆盖熔断状态或新进程的健康状态。
      lost = true;
      clearTimeout(force);
      clearInterval(heartbeat);
      channel.disconnect();
      if (this.connection?.channel.workerId !== channel.workerId) return;
      this.connection = undefined;
      if (!started) ready.reject(invalid());
      else if (!stopping) this.recover();
    });
    this.connection = {
      channel,
      stop: () => {
        if (!stopping) {
          stopping = true;
          clearInterval(heartbeat);
          send({ type: "shutdown" });
          force = setTimeout(() => fail(unavailable()), this.policy.shutdown);
        }
        return exited;
      },
    };
    send({ type: "boot", boot: this.boot });
    try { await ready.promise; }
    catch (error) { await exited; throw error; }
    finally { clearTimeout(timeout); }
  }
}
