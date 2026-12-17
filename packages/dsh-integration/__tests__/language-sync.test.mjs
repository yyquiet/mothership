import { expect, test } from "bun:test";
import { languageChannel } from "../language-sync.ts";
import { syncWorkbenchLanguage } from "../image/appearance/language.mjs";
import { installLocale, msg } from "../image/locale.mjs";
import zh from "../image/locales/zh.json" with { type: "json" };
import en from "../image/locales/en.json" with { type: "json" };

test("DSH dictionaries agree on parameters and native subscriptions keep panel labels live", () => {
  expect(Object.keys(en)).toEqual(Object.keys(zh));
  const params = s => (s.match(/\{\w+\}/g) ?? []).sort();
  for (const key of Object.keys(zh)) {
    expect(zh[key].trim(), key).toBeTruthy();
    expect(en[key].trim(), key).toBeTruthy();
    expect(en[key], key).not.toMatch(/\p{Script=Han}/u);
    expect(params(en[key]), key).toEqual(params(zh[key]));
  }
  let language = "en", dispose, registered;
  installLocale({ effect: fn => { dispose = fn(); }, locale: {
    register: (_, packs) => { registered = packs; return () => { registered = null; }; },
    bind: () => key => (registered[language] ?? registered.en)[key],
  } }, "test");
  try {
    expect(msg("resourcesUsage")).toBe("Resources & Usage");
    language = "zh";
    expect(msg("mySubmissions")).toBe("我的投稿");
    language = "fr";
    expect(msg("enterprisePlugins")).toBe("Enterprise Plugins");
  } finally { dispose(); }
  expect(registered).toBeNull();
});

function withWorkbench(run, initial = "zh") {
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  const browser = new EventTarget();
  Object.defineProperty(globalThis, "window", { value: browser, configurable: true });
  const origin = "https://console.example.test", link = "a".repeat(32);
  const sent = [], messages = [], peer = { postMessage(data, target) {
    messages.push(data);
    sent.push([data.type, data.language, target]);
  } };
  let active = initial, locales = [], notify, update, snapshot = { status: "loading" };
  const writes = [];
  const select = id => { active = id; notify(); writes.push(id); };
  const changeCatalog = id => { locales = [...locales]; active = id; notify(); };
  const ready = (preference, resolved = preference ?? initial) => {
    snapshot = { status: "ready", value: { preference } };
    // Native Locale adopts the Host snapshot before the appearance plugin observes it.
    active = resolved;
    notify();
    update();
  };
  const ctx = { locale: { getSnapshot: () => ({ active, locales }), setLocale: select,
    subscribe(fn) { notify = fn; return () => {}; } },
    configForms: { get: () => ({ getSnapshot: () => snapshot, subscribe(fn) { update = fn; return () => {}; } }) } };
  const receive = (type, language, source = peer, from = origin, token = link) => browser.dispatchEvent(Object.assign(new Event("message"), {
    origin: from, source, data: { channel: languageChannel, link: token, type, language },
  }));
  const stop = syncWorkbenchLanguage(ctx, origin);
  try {
    run({ receive, select, changeCatalog, ready, sent, messages, writes, active: () => active, origin, peer });
  } finally {
    stop();
    if (original) Object.defineProperty(globalThis, "window", original);
    else delete globalThis.window;
  }
}

test("only the launching console can drive DSH, without Host echoes or preference requests", () => {
  withWorkbench(({ receive, select, ready, sent, active, origin, peer }) => {
    receive("hello", "en-US", peer, "https://other.example.test");
    receive("hello", "es");
    receive("change", "en-US");
    expect(sent).toEqual([]);
    receive("hello", "en-US");
    expect(active()).toBe("zh");
    ready("zh");
    expect(active()).toBe("en");
    expect(sent).toEqual([["ready", undefined, origin]]);
    receive("change", "zh-CN", {});
    receive("change", "zh-CN", peer, origin, "b".repeat(32));
    expect(active()).toBe("en");
    select("zh");
    select("en");
    expect(sent.slice(1)).toEqual([["change", "zh-CN", origin], ["change", "en-US", origin]]);
  });
});

test("focus preserves an explicit DSH-only choice before and after the Host saves it", () => {
  withWorkbench(({ receive, ready, select, active, writes, sent }) => {
    ready("en");
    receive("hello", "en-US");
    select("fr");
    receive("hello", "en-US");
    expect(active()).toBe("fr");
    expect(writes).toEqual(["fr"]);
    ready("fr");
    receive("hello", "en-US");
    expect(active()).toBe("fr");
    receive("change", "zh-CN");
    expect(active()).toBe("zh");
    expect(writes).toEqual(["fr", "zh"]);
    expect(sent.filter(([type]) => type === "change")).toEqual([]);
  });
});

test("the latest explicit console change survives focus while Host preferences load", () => {
  withWorkbench(({ receive, ready, active, writes, sent }) => {
    receive("hello", "zh-CN");
    receive("change", "zh-CN");
    receive("change", "en-US");
    receive("hello", "en-US");
    expect(writes).toEqual([]);
    expect(sent.map(([type]) => type)).toEqual(["ready", "ready"]);
    ready("fr");
    expect(active()).toBe("en");
    expect(writes).toEqual(["en"]);
  });
});

test("a provisional browser locale does not block the initial console language", () => {
  withWorkbench(({ receive, ready, active, writes }) => {
    receive("hello", "en-US");
    ready(undefined);
    expect(active()).toBe("en");
    expect(writes).toEqual(["en"]);
  }, "fr");
});

test("an explicit console choice replaces an unavailable preference even when the fallback already matches", () => {
  withWorkbench(({ receive, ready, writes }) => {
    ready("it", "en");
    receive("hello", "en-US");
    expect(writes).toEqual([]);
    receive("change", "en-US");
    receive("change", "en-US");
    expect(writes).toEqual(["en"]);
  }, "en");
});

test("a later native choice during loading supersedes the queued console change", () => {
  withWorkbench(({ receive, select, ready, active, writes }) => {
    receive("hello", "zh-CN");
    receive("change", "en-US");
    select("fr");
    ready("fr");
    expect(active()).toBe("fr");
    expect(writes).toEqual(["fr"]);
  });
});

test("language pack changes and Host fallback do not count as clicks during hydration", () => {
  withWorkbench(({ receive, changeCatalog, ready, sent, writes }) => {
    receive("hello", "zh-CN");
    receive("change", "en-US");
    changeCatalog("fr");
    ready(undefined);
    expect(writes).toEqual(["en"]);
    ready("fr");
    changeCatalog("zh");
    expect(sent.map(([type]) => type)).toEqual(["ready"]);
  });
});

test("first ready signals a native click without disclosing a DSH-only language", () => {
  for (const choice of ["fr", "zh"]) {
    withWorkbench(({ receive, ready, select, messages, writes }) => {
      ready("en");
      select(choice);
      receive("hello", "en-US");
      expect(messages[0].type).toBe("ready");
      expect(messages[0].localChoice).toBe(true);
      expect(messages[0].language).toBeUndefined();
      expect(messages.slice(1).map(data => data.language)).toEqual(choice === "fr" ? [] : ["zh-CN"]);
      receive("hello", choice === "fr" ? "en-US" : "zh-CN");
      expect(messages.at(-1).localChoice).toBeUndefined();
      expect(writes).toEqual([choice]);
    });
  }
});
