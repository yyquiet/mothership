import { expect, test } from "bun:test";
import { mismatch, type WireSchema } from "@mothership/console-sdk";
import { ExtensionWorker } from "../worker/supervisor";
import { streamOperation } from "../stream";

const allow = async () => true;
const failure = "event: error\ndata: {}\n\n";

test("空闲与总时限均终止等待中的生成器，并释放操作生命周期", async () => {
  for (const idle of [true, false]) {
    const lifetime = new AbortController();
    const signal = idle ? lifetime.signal : AbortSignal.any([lifetime.signal, AbortSignal.timeout(30)]);
    const disposed = Promise.withResolvers<void>();
    async function* waiting() {
      try {
        yield { step: 1 };
        if (!signal.aborted) await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
        yield { step: 2 };
      } finally { disposed.resolve(); }
    }
    const response = streamOperation(waiting(), () => true, signal, lifetime, allow, idle ? 30 : 60_000);
    expect(await response.text()).toBe('event: chunk\ndata: {"step":1}\n\n' + failure);
    await disposed.promise;
    expect(lifetime.signal.aborted).toBe(true);
  }
});

test("输出结构错误和处理器异常不向页面泄露内部信息", async () => {
  for (const throws of [true, false]) {
    async function* unsafe() {
      if (throws) throw Error("private");
      yield { extra: "private" };
    }
    const lifetime = new AbortController();
    const response = streamOperation(unsafe(), () => false, lifetime.signal, lifetime, allow);
    expect(await response.text()).toBe(failure);
  }
});

test("下游取消时关闭处理器，不继续发送下一段", async () => {
  const lifetime = new AbortController();
  const disposed = Promise.withResolvers<void>();
  async function* counting() {
    try { for (let n = 0; ; n++) yield { n }; }
    finally { disposed.resolve(); }
  }
  const reader = streamOperation(counting(), () => true, lifetime.signal, lifetime, allow).body!.getReader();
  expect(new TextDecoder().decode((await reader.read()).value)).toContain('{"n":0}');
  await reader.cancel();
  await disposed.promise;
  expect(lifetime.signal.aborted).toBe(true);
  expect((await reader.read()).done).toBe(true);
});

test("Worker 每块已有独立快照，直接校验收到的对象，错误块截断后续输出", async () => {
  const worker = new ExtensionWorker({
    installationId: crypto.randomUUID(), handlers: ["events"], schedules: [], resources: [],
    source: `export function activate(){return {handlers:{async *events(){
      const part = {step: 1}; yield part; part.step = 2; yield part;
      yield new Date(); yield {step: 3};
    }}}}`,
  }, "events@1", async () => false);
  const schema: WireSchema = { type: "object", properties: { step: { type: "integer" } }, required: ["step"], additionalProperties: false };
  const lifetime = new AbortController();
  const received: unknown[] = [], checked: unknown[] = [];
  try {
    await worker.start();
    const source = worker.channel.stream({ kind: "operation", key: "events", requestId: crypto.randomUUID(),
      stream: true, actor: { userId: "test" }, input: {} }, lifetime.signal, () => ({ authorize: async () => {} }));
    async function* observe() {
      for await (const part of source) { received.push(part); yield part; }
    }
    const response = streamOperation(observe(), value => {
      checked.push(value);
      return !mismatch(schema, value, "output");
    }, lifetime.signal, lifetime, allow);
    expect(await response.text()).toBe('event: chunk\ndata: {"step":1}\n\nevent: chunk\ndata: {"step":2}\n\n' + failure);
    expect(received.slice(0, 2)).toEqual([{ step: 1 }, { step: 2 }]);
    expect(checked).toHaveLength(3);
    for (const [i, value] of received.entries()) expect(checked[i]).toBe(value);
  } finally {
    lifetime.abort();
    await worker.close();
  }
});

test("累计数据帧超过 4 MiB 时停止，不交付超限块", async () => {
  const lifetime = new AbortController();
  async function* chunks() {
    yield { text: "x".repeat(2 * 1024 * 1024) };
    yield { text: "y".repeat(2 * 1024 * 1024) };
  }
  const text = await streamOperation(chunks(), () => true, lifetime.signal, lifetime, allow).text();
  expect(text.endsWith(failure)).toBe(true);
  expect(text.match(/event: chunk/g)).toHaveLength(1);
  expect(text.includes("yyyy")).toBe(false);
});
