import { expect, test } from "bun:test";
import { retryHint, exportStatus, exportUrl, canDownload } from "../app-export";
import { currentLanguage, selectLanguage } from "@mothership/ui/i18n";

test("console export links include the stable workspace and organization, never a runtime token", () => {
  const target = { source: "local" as const, workspaceId: crypto.randomUUID(), organizationId: crypto.randomUUID() };
  const id = crypto.randomUUID();
  const url = new URL(exportUrl(target, id), "http://localhost");
  expect(url.pathname).toBe("/api/app-exports/" + id + "/download");
  expect(Object.fromEntries(url.searchParams)).toEqual(target);
  expect(exportUrl(target)).toStartWith("/api/app-exports?");
});

test("expired and incomplete exports cannot be downloaded, locale changes preserve the same deadline", async () => {
  const now = Date.now();
  const ready = { status: "ready" as const, expiresAt: new Date(now + 1000).toISOString() };
  expect(canDownload(ready, now)).toBe(true);
  expect(canDownload(ready, now + 1000)).toBe(false);
  expect(canDownload({ ...ready, status: "verifying" }, now)).toBe(false);
  const language = currentLanguage();
  try {
    await selectLanguage("zh-CN");
    expect(exportStatus(ready, now)).toContain("分钟");
    await selectLanguage("en-US");
    expect(exportStatus(ready, now)).toContain("min");
    expect(exportStatus(ready, now + 1000)).toMatch(/expired/i);
  } finally {
    await selectLanguage(language);
  }
});

test("failed and cancelled records explain how to retry on the original workbench in the current language", async () => {
  const language = currentLanguage();
  try {
    const task = { status: "failed" as const, expiresAt: null };
    await selectLanguage("zh-CN");
    expect(retryHint(task)).toContain("重试");
    expect(retryHint({ ...task, status: "verifying" })).toBeNull();
    await selectLanguage("en-US");
    expect(retryHint({ ...task, status: "cancelled" })).toContain("Retry");
    expect(retryHint({ ...task, status: "ready" })).toBeNull();
  } finally {
    await selectLanguage(language);
  }
});
