import { expect, test } from "bun:test";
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
    const response = streamOperation(async () => waiting(), () => true, signal, lifetime, allow, idle ? 30 : 60_000);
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
    const response = streamOperation(async () => unsafe(), () => false, lifetime.signal, lifetime, allow);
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
  const reader = streamOperation(async () => counting(), () => true, lifetime.signal, lifetime, allow).body!.getReader();
  expect(new TextDecoder().decode((await reader.read()).value)).toContain('{"n":0}');
  await reader.cancel();
  await disposed.promise;
  expect(lifetime.signal.aborted).toBe(true);
  expect((await reader.read()).done).toBe(true);
});
