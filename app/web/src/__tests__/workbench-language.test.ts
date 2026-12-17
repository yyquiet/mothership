import { expect, test } from "bun:test";
import { currentLanguage, selectLanguage } from "@mothership/ui/i18n";
import type { LanguageMessage } from "@mothership/dsh-integration/language-sync";
import { beginWorkbenchLaunch, linkWorkbench, startWorkbenchLanguages } from "../workbench-language";

const origin = "https://workspace.example.test";

function openWorkbench(browser: EventTarget, beforeConnect?: () => void) {
  const sent: LanguageMessage[] = [];
  const tab = { closed: false, postMessage(data: LanguageMessage, target: string) {
    expect(target).toBe(origin);
    sent.push(data);
  } };
  const launch = beginWorkbenchLaunch(tab as unknown as Window);
  beforeConnect?.();
  browser.dispatchEvent(new Event("focus"));
  expect(sent).toEqual([]);
  linkWorkbench(launch, origin);
  browser.dispatchEvent(new Event("focus"));
  const { channel, link } = sent[0];
  const receive = (type: LanguageMessage["type"], fields: Record<string, unknown> = {}, from = origin, source: unknown = tab) =>
    browser.dispatchEvent(Object.assign(new Event("message"), { origin: from, source,
      data: { channel, type, link, ...fields } }));
  const changes = () => sent.filter(message => message.type === "change").map(message => message.language);
  return { tab, receive, changes, sent, link };
}

function withConsole(run: (open: (beforeConnect?: () => void) => ReturnType<typeof openWorkbench>, storage: Map<string, string>) => void) {
  const initial = currentLanguage();
  const oldWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const oldSession = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  const browser = new EventTarget(), storage = new Map<string, string>();
  const cache = { setItem: (k: string, v: string) => storage.set(k, v), getItem: (k: string) => storage.get(k),
    removeItem: (k: string) => storage.delete(k) };
  Object.defineProperty(globalThis, "window", { configurable: true, value: Object.assign(browser, { localStorage: cache }) });
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: cache });
  const tabs: { closed: boolean }[] = [];
  const stop = startWorkbenchLanguages();
  try {
    selectLanguage("zh-CN");
    run(beforeConnect => {
      const workbench = openWorkbench(browser, beforeConnect);
      tabs.push(workbench.tab);
      return workbench;
    }, storage);
  } finally {
    for (const tab of tabs) tab.closed = true;
    browser.dispatchEvent(new Event("focus"));
    stop();
    selectLanguage(initial);
    if (oldWindow) Object.defineProperty(globalThis, "window", oldWindow);
    else Reflect.deleteProperty(globalThis, "window");
    if (oldSession) Object.defineProperty(globalThis, "sessionStorage", oldSession);
    else Reflect.deleteProperty(globalThis, "sessionStorage");
  }
}

test("the launching browser accepts only the linked origin, window and language, without echoing", () => {
  withConsole((open, storage) => {
    const { tab, receive, changes } = open();
    receive("ready");
    selectLanguage("en-US");
    expect(storage.get("mothership:language")).toBe("en-US");
    receive("change", { language: "zh-CN" }, "https://other.example.test");
    receive("change", { language: "zh-CN" }, origin, { ...tab });
    receive("change", { language: "zh-CN", link: "bad" });
    receive("change", { language: "fr" });
    expect(currentLanguage()).toBe("en-US");
    receive("change", { language: "zh-CN" });
    expect(storage.get("mothership:language")).toBe("zh-CN");
    expect(currentLanguage()).toBe("zh-CN");
    expect(changes()).toEqual(["en-US"]);
  });
});

test("only a verified ready flushes the last explicit choice once per workbench", () => {
  withConsole(open => {
    const first = open(), second = open();
    selectLanguage("en-US");
    selectLanguage("zh-CN");
    first.receive("ready", {}, "https://other.example.test");
    first.receive("ready", {}, origin, { ...first.tab });
    first.receive("ready", { link: second.link });
    first.receive("ready", { localChoice: "fr" });
    first.receive("refresh");
    expect(first.changes()).toEqual([]);
    first.receive("ready");
    first.receive("ready");
    expect(first.changes()).toEqual(["zh-CN"]);
    selectLanguage("en-US");
    expect(first.changes()).toEqual(["zh-CN", "en-US"]);
    expect(second.changes()).toEqual([]);
    second.receive("ready");
    second.receive("ready");
    expect(second.changes()).toEqual(["en-US"]);
  });
});

test("passive handshakes never turn the initial language into an explicit choice", () => {
  withConsole(open => {
    const { receive, sent } = open();
    receive("ready");
    receive("refresh");
    receive("ready");
    expect(sent.map(message => message.type)).toEqual(["hello", "hello"]);
  });
});

test("a reloading workbench waits for a fresh ready even when reselecting the same language", () => {
  withConsole(open => {
    const { receive, changes } = open();
    receive("ready");
    receive("leaving");
    selectLanguage("zh-CN");
    expect(changes()).toEqual([]);
    receive("ready");
    expect(changes()).toEqual(["zh-CN"]);
  });
});

test("a native selection before binding cancels the pending console choice even on repeated ready", () => {
  withConsole(open => {
    const { receive, changes } = open();
    selectLanguage("en-US");
    receive("ready", { localChoice: true });
    receive("ready");
    expect(changes()).toEqual([]);
    selectLanguage("en-US");
    expect(changes()).toEqual(["en-US"]);
  });
});

test("startup choices survive connect even when the last click returns to the initial language", () => {
  withConsole(open => {
    const first = open(() => {
      selectLanguage("en-US");
      selectLanguage("zh-CN");
    });
    const second = open();
    second.receive("ready");
    first.receive("ready");
    first.receive("ready");
    expect(first.changes()).toEqual(["zh-CN"]);
    expect(second.changes()).toEqual([]);
  });
});

test("a later console or native choice supersedes the pre-connect selection", () => {
  withConsole(open => {
    const first = open(() => selectLanguage("en-US"));
    selectLanguage("zh-CN");
    first.receive("ready");
    expect(first.changes()).toEqual(["zh-CN"]);
    const second = open(() => selectLanguage("en-US"));
    second.receive("ready", { localChoice: true });
    expect(second.changes()).toEqual([]);
  });
});

test("an abandoned launch cannot pass its selection to a retry", () => {
  withConsole(open => {
    const aborted = beginWorkbenchLaunch({ closed: false } as Window);
    selectLanguage("en-US");
    Object.assign(aborted.tab, { closed: true });
    const retry = open();
    retry.receive("ready");
    expect(retry.changes()).toEqual([]);
  });
});
