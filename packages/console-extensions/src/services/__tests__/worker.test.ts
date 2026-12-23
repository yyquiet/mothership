import { expect, spyOn, test } from "bun:test";
import { ExtensionWorker } from "../worker/supervisor";
import { Capabilities, type Access } from "../worker/capabilities";
import { loadError } from "../../errors";
import type { Call } from "../worker/protocol";

// 仅压缩监督时钟，执行与生产相同的 Bun 入口、IPC 和强制退出路径。
const policy = { startup: 2000, heartbeat: 120, shutdown: 150, window: 30_000, delays: [10, 20, 30] };
const worker = (source: string, timing = policy, allowed = async () => true) => new ExtensionWorker({
  installationId: crypto.randomUUID(), source, handlers: ["run"], resources: [], schedules: [],
}, "fixture@1", allowed, timing);
const call = (mode: string, stream = false): Call => ({ kind: "operation", key: "run", requestId: crypto.randomUUID(),
  input: { mode }, actor: { userId: "reader" }, stream });
const signal = () => AbortSignal.timeout(3000);
const source = `export function activate() {
  let count = 0;
  return { handlers: { async run({input, signal, actor}) {
    if (input.mode === "loop") for (;;) {}
    if (input.mode === "exit") process.exit(7);
    if (input.mode === "fault") throw Error("private-value");
    if (input.mode === "cancel") await new Promise(resolve => signal.addEventListener("abort", resolve));
    return {pid:process.pid, count:++count, userId:actor.userId, host:!!process.env.MOTHERSHIP_TEST_DATABASE_URL};
  } } };
}`;
async function running(instance: ExtensionWorker) {
  const deadline = performance.now() + 2500;
  while (instance.health === "recovering" && performance.now() < deadline) await Bun.sleep(10);
  expect(instance.health).toBe("running");
}

test("激活死循环有界终止，处理器缺失不发布，清理卡死也可退出", async () => {
  const hung = worker("export function activate(){for (;;) {}}", { ...policy, startup: 300 });
  await expect(hung.start()).rejects.toThrow("启动超时");
  const missing = worker("export function activate(){return {handlers:{other(){}}}}");
  await expect(missing.start()).rejects.toThrow("激活失败");
  const stuck = worker("export function activate(){return {handlers:{run(){}},dispose(){for (;;) {}}}}");
  await stuck.start();
  const old = stuck.channel;
  await stuck.close();
  await expect(old.request(call("read"), signal())).rejects.toMatchObject({ status: 503 });
});

test("两个安装拥有独立进程，死循环和退出不阻塞其他安装，三次恢复后熔断且可以手动重试", async () => {
  const bad = worker(source), good = worker(source);
  try {
    await Promise.all([bad.start(), good.start()]);
    const read = () => good.channel.request(call("read"), signal());
    const a = await read() as { pid: number };
    const old = bad.channel;
    const b = await bad.channel.request(call("read"), signal()) as { pid: number };
    expect(a.pid).not.toBe(process.pid);
    expect(b.pid).not.toBe(a.pid);
    expect(a).toMatchObject({ count: 1, host: false, userId: "reader" });
    const blocked = bad.channel.request(call("loop"), signal());
    const interrupted = blocked.catch(error => error);
    expect(await read()).toMatchObject({ pid: a.pid, count: 2 });
    expect(await interrupted).toMatchObject({ code: "EXTENSION_WORKER_UNAVAILABLE" });
    for (let n = 0; n < 3; n++) {
      await running(bad);
      expect(old.signal.aborted).toBe(true);
      expect(bad.channel.workerId).not.toBe(old.workerId);
      await expect(old.request(call("read"), signal())).rejects.toMatchObject({ status: 503 });
      expect(await bad.channel.request(call("read"), signal())).toMatchObject({ count: 1 });
      await expect(bad.channel.request(call("exit"), signal())).rejects.toMatchObject({ status: 503 });
    }
    const deadline = performance.now() + 1000;
    while (bad.health === "recovering" && performance.now() < deadline) await Bun.sleep(10);
    expect(bad.health).toBe("tripped");
    expect(() => bad.channel).toThrow("扩展进程不可用");
    let retries = 0;
    const audit = async () => { retries++; };
    await bad.retry(audit);
    expect(await bad.channel.request(call("read"), signal())).toMatchObject({ count: 1 });
    await expect(bad.retry(audit)).rejects.toMatchObject({ status: 409 });
    expect(retries).toBe(1);
    expect(await read()).toMatchObject({ pid: a.pid, count: 3 });
  } finally { await Promise.all([bad.close(), good.close()]); }
});

test.serial("进程退出后迟到的 IPC 断开通知不能覆盖熔断状态或阻止手动重试", async () => {
  const instance = worker(source, { ...policy, delays: [] });
  // 仍启动真实进程，只把 IPC 断开通知留到 exited 处理完成后交付。
  const spawn = Bun.spawn;
  let disconnect: (() => void | Promise<void>) | undefined;
  const launch = spyOn(Bun, "spawn").mockImplementationOnce(((command, options) => {
    disconnect = options?.onDisconnect;
    return spawn(command, { ...options, onDisconnect: undefined });
  }) as typeof Bun.spawn);
  try {
    await instance.start();
    await expect(instance.channel.request(call("exit"), signal())).rejects.toMatchObject({ code: "EXTENSION_WORKER_UNAVAILABLE" });
    expect(instance.health).toBe("tripped");
    await disconnect!();
    expect(instance.health).toBe("tripped");
    await instance.retry(async () => {});
    expect(instance.health).toBe("running");
  } finally { launch.mockRestore(); await instance.close(); }
});

test("退避期间停用后自动恢复和手动重试均不激活，重试握手中停用须等待", async () => {
  let enabled = true;
  const checked = Promise.withResolvers<void>();
  const instance = worker(source, policy, async () => { checked.resolve(); return enabled; });
  try {
    await instance.start();
    await instance.exclusive(async () => {
      await expect(instance.channel.request(call("exit"), signal())).rejects.toMatchObject({ status: 503 });
      enabled = false;
    });
    await checked.promise;
    await expect(instance.retry(async () => { throw Error("不应记录重试"); })).rejects.toMatchObject({ status: 409 });
    expect(instance.health).toBe("tripped");
    enabled = true;
    const audited = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
    const retry = instance.retry(async () => { audited.resolve(); await resume.promise; });
    await audited.promise;
    const disable = instance.exclusive(async () => { enabled = false; return instance.health; });
    resume.resolve();
    await retry;
    expect(await disable).toBe("running");
    await expect(instance.channel.request(call("exit"), signal())).rejects.toMatchObject({ status: 503 });
    const until = performance.now() + 1000;
    while (instance.health === "recovering" && performance.now() < until) await Bun.sleep(10);
    expect(instance.health).toBe("tripped");
  } finally { await instance.close(); }
});

test("业务异常和请求超时不重启进程，错误不透传私密内容", async () => {
  const instance = worker(source);
  try {
    await instance.start();
    const { channel } = instance;
    const before = await channel.request(call("read"), signal()) as { pid: number };
    await expect(channel.request(call("fault"), signal())).rejects.toMatchObject({ status: 502, message: "扩展执行失败" });
    await expect(channel.request(call("cancel"), AbortSignal.timeout(50))).rejects.toMatchObject({ code: "EXTENSION_CALL_CANCELLED" });
    expect(await channel.request(call("read"), signal())).toMatchObject({ pid: before.pid });
  } finally { await instance.close(); }
});

const config = { revision: 1, values: {}, pending: [], configured: [] };
const access = (): Access => ({
  authorize: async () => {},
  config: { read: async () => config }, secrets: { get: async () => undefined },
});

test("心跳正常但忽略取消时回收进程，普通请求立即结束，任务等到退出才释放", async () => {
  const instance = new ExtensionWorker({ installationId: crypto.randomUUID(), handlers: ["run"], schedules: ["hang"], resources: [],
    services: { jobs: ["wait"] },
    source: `export function activate() { return {
      handlers: { run: ({input}) => input.mode === 'hang' ? new Promise(()=>{}) : process.pid },
      services: { jobs: { wait: () => new Promise(()=>{}) } },
      schedules: { hang: () => new Promise(()=>{}) }
    }; }` }, "hung@1", async () => true, policy);
  try {
    await instance.start();
    const pid = () => instance.channel.request(call("read"), signal());
    const first = await pid();
    const lost = instance.channel.request(call("hang"), AbortSignal.timeout(40));
    const interrupted = instance.channel.request(call("hang"), signal()).catch(error => error);
    await expect(lost).rejects.toMatchObject({ code: "EXTENSION_CALL_CANCELLED" });
    expect(await pid()).toBe(first);
    expect(await interrupted).toMatchObject({ code: "EXTENSION_WORKER_UNAVAILABLE" });
    await running(instance);
    const second = await pid();
    expect(second).not.toBe(first);
    const scheduled: Call = { kind: "schedule", key: "hang", task: {
      runId: crypto.randomUUID(), scheduledAt: new Date().toISOString(), trigger: "scheduled",
    } };
    await expect(instance.channel.request(scheduled, AbortSignal.timeout(40))).rejects.toMatchObject({ code: "EXTENSION_CALL_CANCELLED" });
    await running(instance);
    expect(await pid()).not.toBe(second);
    const channel = instance.channel;
    await expect(channel.request({ kind: "service", actor: { kind: "service", installationId: crypto.randomUUID() },
      requestId: crypto.randomUUID(), key: "jobs", method: "wait", input: {} }, AbortSignal.timeout(40)))
      .rejects.toMatchObject({ code: "EXTENSION_CALL_CANCELLED" });
    expect(channel.signal.aborted).toBe(true);
  } finally { await instance.close(); }
});

test("安装间并发额度独立，满载时拒绝新调用，完成后归还双向额度", async () => {
  const script = `export function activate(){return {handlers:{run:({config,input})=>input.mode==='read'?config.read():process.pid}}}`;
  const one = worker(script), two = worker(script);
  const gate = Promise.withResolvers<void>();
  const full = Promise.withResolvers<void>();
  let reads = 0;
  const bind = () => ({ ...access(), config: { async read() {
    if (++reads === 16) full.resolve();
    await gate.promise;
    return config;
  } } });
  try {
    await Promise.all([one.start(), two.start()]);
    const read = () => one.channel.request(call("read"), signal(), bind);
    const pending = Promise.all(Array.from({ length: 16 }, read));
    await full.promise;
    await expect(read()).rejects.toMatchObject({ status: 429, code: "EXTENSION_CALL_LIMIT" });
    expect((await two.channel.request(call("read"), signal(), access))).toEqual(config);
    gate.resolve();
    expect(await pending).toEqual(Array(16).fill(config));
    expect(await read()).toEqual(config);
    const calls = Promise.all(Array.from({ length: 32 }, () => one.channel.request(call("pid"), signal())));
    await expect(one.channel.request(call("pid"), signal())).rejects.toMatchObject({ status: 429, code: "EXTENSION_CALL_LIMIT" });
    expect(() => one.channel.stream(call("stream", true), signal(), access)).toThrow(expect.objectContaining({
      status: 429, code: "EXTENSION_CALL_LIMIT",
    }));
    const pids = await calls;
    expect(await one.channel.request(call("pid"), signal())).toBe(pids[0]);
  } finally { gate.resolve(); await Promise.all([one.close(), two.close()]); }
});

test("资源文件代理拒绝伪造路径、通用空间、写入、删除和上传凭证请求", async () => {
  const caps = new Capabilities({ authorize: async () => {}, resourceStorage: {
    read: async () => "approved", readBytes: async () => null, stat: async () => ({ size: 8 }),
    createDownloadTicket: async () => ({ url: "/file", size: 8, expiresAt: 1000 }),
  } }, signal());
  expect(await caps.handle("read", [])).toBe("approved");
  for (const method of ["read", "readBytes", "stat", "download", "delete", "exists", "list"])
    await expect(caps.handle(method, ["other"])).rejects.toMatchObject({ status: 403 });
  await expect(caps.handle("write", ["other", "data"])).rejects.toMatchObject({ status: 403 });
  await expect(caps.handle("upload", ["other", 4])).rejects.toMatchObject({ status: 403 });
  const legacy = new Capabilities({ authorize: async () => {} }, signal());
  await expect(legacy.handle("download", [])).rejects.toMatchObject({ status: 403 });
});

test("资源整空间代理只允许单路径读请求，拒绝伪造空间、写入、删除和上传", async () => {
  const caps = new Capabilities({ authorize: async () => {}, resourceStorage: {
    list: async () => ["file"], read: async path => path, readBytes: async () => null, stat: async () => ({ size: 4 }),
    createDownloadTicket: async path => ({ url: "/" + path, size: 4, expiresAt: 1000 }),
  } }, signal());
  for (const method of ["read", "readBytes", "list", "stat", "download"]) {
    await expect(caps.handle(method, [])).rejects.toMatchObject({ status: 403 });
    await expect(caps.handle(method, ["other", "file"])).rejects.toMatchObject({ status: 403 });
  }
  await expect(caps.handle("write", ["file", "data"])).rejects.toMatchObject({ status: 403 });
  await expect(caps.handle("upload", ["file", 4])).rejects.toMatchObject({ status: 403 });
  await expect(caps.handle("delete", ["file"])).rejects.toMatchObject({ status: 403 });
});

test("仅声明普通聊天时 Worker 不暴露流式方法，直接请求也被宿主拒绝", async () => {
  const instance = worker(`export function activate(){return {handlers:{run:({models}) => typeof models.stream}}}`);
  const bind = () => ({ ...access(), models: { async chat() { return { content: "普通回答" }; } } });
  try {
    await instance.start();
    expect(await instance.channel.request(call("probe"), signal(), bind)).toBe("undefined");
    const caps = new Capabilities(bind(), signal());
    await expect(caps.handle("stream", [{}])).rejects.toMatchObject({ status: 403 });
    expect(await caps.handle("chat", [{}])).toEqual({ content: "普通回答" });
  } finally { await instance.close(); }
});

test("Worker 捕获可选服务停用错误后正常返回，仍记录宿主拒绝", async () => {
  const instance = worker(`export function activate(){return {handlers:{async run({services}) {
    try { return await services.docs.read({}); } catch { return 'degraded'; }
  }}}}`);
  const recorded: string[] = [];
  try {
    await instance.start();
    const result = await instance.channel.request(call("read"), signal(), () => ({ ...access(),
      denied: async code => { recorded.push(code); },
      rpc: { methods: { docs: ["read"] }, async call() { throw loadError(503, "EXTENSION_SERVICE_UNAVAILABLE"); } },
    }));
    expect(result).toBe("degraded");
    expect(recorded).toEqual(["EXTENSION_SERVICE_UNAVAILABLE"]);
  } finally { await instance.close(); }
});

test.serial("嵌套服务拒绝后审计回调异常，仍交付原始宿主错误，日志不带异常正文", async () => {
  const unavailable = loadError(503, "EXTENSION_SERVICE_UNAVAILABLE");
  const caps = new Capabilities({ ...access(),
    async denied() { throw Error("private-database-error"); },
    rpc: { methods: { docs: ["read"] }, async call() { throw unavailable; } },
  }, signal());
  const log = spyOn(console, "warn").mockImplementation(() => {});
  try {
    await expect(caps.handle("service", ["docs", "read", {}, undefined])).rejects.toBe(unavailable);
    expect(log).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(log.mock.calls)).not.toContain("private-database-error");
  } finally { log.mockRestore(); caps.close(); }
});

test("注册流后至首次拉取前撤权，不发起上游计费请求", async () => {
  let allowed = true, started = 0;
  const caps = new Capabilities({ ...access(),
    async authorize() { if (!allowed) throw Error("已撤权"); },
    models: {
      async chat() { throw Error("不应调用普通对话"); },
      async *stream() { started++; yield { content: "不应交付" }; },
    },
  }, signal());
  try {
    const handle = await caps.handle("stream", [{}]);
    allowed = false;
    await expect(caps.handle("next", [handle])).rejects.toThrow("已撤权");
    expect(started).toBe(0);
  } finally { caps.close(); }
});

test("模型增量不逐段查库，首段、尾帧和静默期间撤权仍终止交付", async () => {
  const instance = worker(`export function activate(){return {handlers:{async run({models,input}) {
    if (input.mode === 'parallel') {
      const streams = Array.from({length:5}, () => models.stream({}));
      try { for (const stream of streams) await stream.next(); }
      finally { for (const stream of streams) await stream.return(); }
    }
    let text = '';
    for await (const part of models.stream({})) text += part.content;
    return text;
  }}}}`);
  let checks = 0, allowed = true;
  const request = (mode: string) => instance.channel.request(call(mode), AbortSignal.timeout(6500), signal => ({
    ...access(),
    async authorize() { checks++; if (!allowed) throw Error("失效"); },
    models: {
      async chat() { throw Error("不应调用普通对话"); },
      async *stream() {
        if (mode === "first") allowed = false;
        for (let i = 0; i < 256; i++) yield { content: "一" };
        if (mode === "tail" || mode === "idle") allowed = false;
        if (mode === "idle") await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
      },
    },
  }));
  try {
    await instance.start();
    expect(await request("all")).toBe("一".repeat(256));
    expect(checks).toBeLessThan(6);
    await expect(request("parallel")).rejects.toMatchObject({ status: 429, code: "EXTENSION_MODEL_STREAM_LIMIT" });
    for (const mode of ["first", "tail", "idle"]) {
      allowed = true;
      await expect(request(mode)).rejects.toMatchObject({ status: mode === "idle" ? 403 : 502 });
    }
    expect(instance.health).toBe("running");
  } finally { await instance.close(); }
}, 9000);

test("流按需推进，调用完成后旧代理失效，重新读取时执行最新授权", async () => {
  const instance = worker(`export function activate(){
    let prior, step = 0;
    return {handlers:{run({input,config}) {
      if (input.mode === "step") return step;
      if (input.mode === "late") return prior.read();
      prior = config;
      return (async function*(){yield ++step; step++; yield await config.read()})();
    }}};
  }`);
  let allowed = true;
  const bind = (): Access => ({
    authorize: async () => { if (!allowed) throw Error("denied"); },
    config: { read: async () => ({ revision: 1, values: {}, pending: [], configured: [] }) },
    secrets: { get: async () => undefined },
  });
  try {
    await instance.start();
    const { channel } = instance;
    const stream = channel.stream(call("stream", true), signal(), bind);
    expect((await stream.next()).value).toBe(1);
    expect(await channel.request(call("step"), signal())).toBe(1);
    allowed = false;
    await expect(stream.next()).rejects.toMatchObject({ status: 502 });
    allowed = true;
    await expect(channel.request(call("late"), signal(), bind)).rejects.toMatchObject({ status: 502 });
  } finally { await instance.close(); }
});
