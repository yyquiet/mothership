import { expect, test } from "bun:test";
import { createWorkbenchRecovery } from "../image/appearance/recovery.mjs";

/** Advances wall time and asynchronous completions without waiting through deployment windows. */
function fixture() {
  let time = 0, online = true, visible = true, sequence = 0;
  const timers = new Map(), connections = [], checks = [];
  let reply = async () => ({ status: 200 });
  const recovery = createWorkbenchRecovery({
    now: () => time,
    schedule: (callback, delay) => { const id = ++sequence; timers.set(id, { callback, at: time + delay }); return id; },
    cancel: id => timers.delete(id),
    available: () => online && visible,
    connect(events) {
      const item = { ...events, at: time, stopped: false };
      connections.push(item);
      return () => { item.stopped = true; };
    },
    check: signal => { checks.push({ at: time, signal }); return reply(signal); },
  });
  const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
  async function advance(ms) {
    const end = time + ms;
    for (;;) {
      const next = [...timers.entries()].filter(([, value]) => value.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      const [id, value] = next;
      time = value.at;
      timers.delete(id);
      value.callback();
      await flush();
    }
    time = end;
    await flush();
  }
  recovery.start();
  connections[0].ready();
  return { recovery, connections, checks, advance, flush, timers,
    lose: () => connections.at(-1).lost(),
    reply: value => { reply = value; },
    availability(value) { ({ online = online, visible = visible } = value); recovery.resume(); },
  };
}

test("retries after 2, 4, 8 and then 15 seconds until the original 180 second deadline", async () => {
  const f = fixture();
  f.lose();
  for (const delay of [2000, 4000, 8000, ...Array(11).fill(15000)]) {
    const count = f.connections.length;
    await f.advance(delay - 1);
    expect(f.connections).toHaveLength(count);
    await f.advance(1);
    expect(f.connections).toHaveLength(count + 1);
    f.lose();
  }
  expect(f.checks.map(row => row.at)).toEqual([2000, 6000, 14000, 29000, 44000, 59000, 74000, 89000, 104000, 119000, 134000, 149000, 164000, 179000]);
  await f.advance(1000);
  expect(f.recovery.getSnapshot().status).toBe("exhausted");
  expect(f.timers.size).toBe(0);
  f.availability({ online: true, visible: true });
  await f.advance(300000);
  expect(f.connections).toHaveLength(15);
});

test("401 stops recovery immediately and late native callbacks cannot restore it", async () => {
  const f = fixture();
  f.reply(async () => ({ status: 401 }));
  f.lose();
  await f.advance(2000);
  expect(f.recovery.getSnapshot().status).toBe("denied");
  expect(f.connections).toHaveLength(1);
  f.connections[0].ready();
  f.availability({ visible: true });
  await f.advance(300000);
  expect(f.recovery.getSnapshot().status).toBe("denied");
  expect(f.checks).toHaveLength(1);
});

test("transient HTTP errors retry without opening a native connection or replaying an operation", async () => {
  const f = fixture();
  f.reply(async () => ({ status: 503 }));
  f.lose();
  await f.advance(6000);
  expect(f.checks).toHaveLength(2);
  expect(f.connections).toHaveLength(1);
  f.reply(async () => ({ status: 200 }));
  await f.advance(8000);
  expect(f.connections).toHaveLength(2);
  f.connections[1].ready();
  expect(f.recovery.getSnapshot().status).toBe("connected");
  await f.advance(300000);
  expect(f.checks).toHaveLength(3);
});

test("a successful generation clears the old deadline and the next outage starts at two seconds", async () => {
  const f = fixture();
  f.lose();
  await f.advance(2000);
  f.connections.at(-1).ready();
  await f.advance(179000);
  expect(f.recovery.getSnapshot().status).toBe("connected");
  f.lose();
  await f.advance(1999);
  expect(f.connections).toHaveLength(2);
  await f.advance(1);
  expect(f.connections).toHaveLength(3);
});

test("offline and hidden states pause attempts without extending or restarting the deadline", async () => {
  const f = fixture();
  f.lose();
  f.availability({ visible: false });
  await f.advance(30000);
  expect(f.checks).toHaveLength(0);
  f.availability({ visible: true });
  await f.flush();
  expect(f.checks).toHaveLength(1);
  f.availability({ online: false });
  await f.advance(150000);
  expect(f.recovery.getSnapshot().status).toBe("exhausted");
  f.availability({ online: true });
  await f.advance(30000);
  expect(f.checks).toHaveLength(1);
});

test("a hung check times out at five seconds and repeated resume events cannot duplicate it", async () => {
  const f = fixture();
  let settle;
  f.reply(() => new Promise(resolve => { settle = resolve; }));
  f.lose();
  await f.advance(2000);
  f.recovery.resume();
  f.recovery.resume();
  expect(f.checks).toHaveLength(1);
  await f.advance(5000);
  expect(f.checks[0].signal.aborted).toBe(true);
  settle({ status: 401 });
  await f.flush();
  expect(f.recovery.getSnapshot().status).toBe("connecting");
  f.reply(async () => ({ status: 200 }));
  await f.advance(4000);
  expect(f.connections).toHaveLength(2);
});

test("the 180 second deadline aborts an active native attempt and ignores late readiness", async () => {
  const f = fixture();
  f.lose();
  for (const delay of [2000, 4000, 8000, ...Array(10).fill(15000)]) {
    await f.advance(delay);
    f.lose();
  }
  await f.advance(15000);
  const last = f.connections.at(-1);
  expect(last.at).toBe(179000);
  await f.advance(1000);
  expect(last.stopped).toBe(true);
  last.ready();
  expect(f.recovery.getSnapshot().status).toBe("exhausted");
});

test("dispose cancels all work and rejects completions and further resumes", async () => {
  const f = fixture();
  f.lose();
  f.recovery.dispose();
  f.recovery.resume();
  await f.advance(300000);
  expect(f.checks).toHaveLength(0);
  expect(f.timers.size).toBe(0);
});

test("pausing an opening generation waits for its settled loss before another generation can start", async () => {
  const f = fixture();
  f.lose();
  await f.advance(2000);
  const opening = f.connections.at(-1);
  f.availability({ visible: false });
  f.availability({ visible: true });
  await f.flush();
  expect(opening.stopped).toBe(false);
  expect(f.connections).toHaveLength(2);
  opening.lost();
  await f.advance(4000);
  expect(opening.stopped).toBe(true);
  expect(f.connections).toHaveLength(3);
});

test("transport loss starts the deadline even while a native generation is still cleaning up", async () => {
  const f = fixture();
  f.recovery.interrupted();
  expect(f.connections[0].stopped).toBe(false);
  await f.advance(180000);
  expect(f.connections[0].stopped).toBe(true);
  expect(f.recovery.getSnapshot().status).toBe("exhausted");
});
