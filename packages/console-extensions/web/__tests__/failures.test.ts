import { expect, test } from "bun:test";
import { ApiError } from "@mothership/api/client";
import type { BrowserApi } from "@mothership/ui";
import { currentLanguage, errorMessage, failureMessage, MessageError, selectLanguage } from "@mothership/ui/i18n";
import { streamOperation } from "../stream";

test("两个大小限制按当前语言和实际字节数展示，旧记录保留原文", () => {
  const previous = currentLanguage();
  try {
    for (const locale of ["en-US", "zh-CN"]) {
      selectLanguage(locale);
      for (const code of ["EXTENSION_FILE_SIZE_LIMIT", "EXTENSION_PACKAGE_SIZE_LIMIT"]) {
        for (const size of [16, 64]) {
          const error = new ApiError(422, "legacy", code, "attempt", { params: { maxBytes: size * 1048576, lng: "xx" } });
          expect(errorMessage(error)).toContain(size + " MiB");
        }
        expect(failureMessage({ code, message: "legacy" })).toBe("legacy");
      }
      expect(failureMessage({ code: null, message: "归档读取失败" })).toBe("归档读取失败");
      expect(failureMessage({ code: "EXTENSION_ARCHIVE_READ_FAILED", message: "归档读取失败" }))
        .toContain(locale === "en-US" ? "Could not read" : "归档读取失败");
    }
  } finally { selectLanguage(previous); }
});

test("服务诊断随语言切换显示候选、方法和版本，缺参回退且不回显原始异常", () => {
  const previous = currentLanguage();
  const diagnostic = (reason: string, method?: string) => failureMessage({ code: "EXTENSION_SERVICE_REQUIRED",
    details: { params: { reason, contract: "notifications.send", declared: "^1", services: "alpha, beta", current: "1.0.0", method, token: "secret" } } });
  try {
    for (const locale of ["zh-CN", "en-US"]) {
      selectLanguage(locale);
      const ambiguous = diagnostic("AMBIGUOUS");
      for (const part of ["alpha", "beta", "notifications.send", "^1", locale === "zh-CN" ? "未指定" : "none was selected"])
        expect(ambiguous).toContain(part);
      expect(diagnostic("INPUT", "notify")).toContain("notify");
      expect(diagnostic("VERSION")).toContain("1.0.0");
      for (const reason of ["INPUT", "MISSING", "REMOVED", "PERMISSION", "PROVIDER", "BAD"]) {
        expect(diagnostic(reason)).not.toMatch(/secret|\{\{/);
      }
    }
  } finally { selectLanguage(previous); }
});

test("扩展上传和历史加载按 SDK 原因切换语言", () => {
  const previous = currentLanguage();
  try {
    for (const [code, zh, en] of [
      ["EXTENSION_SDK_VERSION_INCOMPATIBLE", "版本不兼容", "incompatible"],
      ["EXTENSION_SDK_POINT_MISSING", "扩展点", "extension point"],
      ["EXTENSION_SDK_MODELS_REQUIRED", "定时任务", "scheduled task"],
    ]) {
      const error = new ApiError(422, "legacy", code, "request");
      selectLanguage("zh-CN");
      expect(errorMessage(error)).toContain(zh);
      selectLanguage("en-US");
      expect(failureMessage({ code, message: error.message })).toContain(en);
    }
  } finally { selectLanguage(previous); }
});

test("开流前保留接口错误和请求编号，开流后隐藏异常数据，不重放请求", async () => {
  const previous = currentLanguage();
  const denied = new ApiError(409, "请刷新扩展页面", "EXTENSION_GENERATION_CHANGED", "request-id");
  let requests = 0;
  const read = (body?: string) => {
    const api = Object.assign(() => Promise.reject(), { page: () => Promise.reject(), receipt: () => Promise.reject(), async raw() {
      requests++;
      if (!body) throw denied;
      return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
    } }) satisfies BrowserApi;
    return streamOperation(api, "/stream", "generation", {}, new AbortController().signal).next();
  };
  try {
    await expect(read()).rejects.toBe(denied);
    for (const event of ["event: error\ndata: {}\n\n", "event: chunk\ndata: private-token\n\n", ": eof\n\n"]) {
      const error = await read(event).catch(error => error);
      expect(error).toBeInstanceOf(MessageError);
      expect(error.message).not.toContain("private");
      selectLanguage("en-US");
      const english = errorMessage(error);
      selectLanguage("zh-CN");
      expect(errorMessage(error)).not.toBe(english);
    }
    expect(requests).toBe(4);
  } finally { selectLanguage(previous); }
});

test("extension failure locations follow the current language via details.params.location only", () => {
  const previous = currentLanguage();
  try {
    const code = "EXTENSION_CONTRACT_INVALID";
    for (const locale of ["zh-CN", "en-US"]) {
      selectLanguage(locale);
      const summary = failureMessage({ code });
      expect(summary).toContain(locale === "zh-CN" ? "扩展契约" : "extension contract");
      const location = "output.answer";
      const current = failureMessage({ code, details: { params: { location } } });
      expect(current).toContain(location);
      expect(current).toContain(summary);
      expect(failureMessage({ code, details: { location } })).toBe(summary);
      expect(failureMessage({ code, details: { params: { location: "private/raw" } } })).toBe(summary);
      expect(failureMessage({ code: "EXTENSION_CONFIG_INVALID", details: { params: { location: "config.size" } } })).toContain("config.size");
    }
  } finally { selectLanguage(previous); }
});

test("structured extension load failure params render in both languages and drop invalid values", () => {
  const previous = currentLanguage();
  try {
    for (const locale of ["zh-CN", "en-US"]) {
      selectLanguage(locale);
      expect(failureMessage({ code: "EXTENSION_GROUP_CONFLICT", details: { params: { group: "common" } } })).toContain("common");
      expect(failureMessage({ code: "EXTENSION_GROUP_CONFLICT", details: { params: { group: "/private" } } })).not.toContain("private");
      expect(failureMessage({ code: "EXTENSION_SDK_PAGE_BINDING", details: { params: { page: "overview" } } })).toContain("overview");
      expect(failureMessage({ code: "EXTENSION_SDK_ENTRY_IMPORT", details: { params: { entry: "server.mjs" } } })).toContain("server.mjs");
      expect(failureMessage({ code: "EXTENSION_SDK_VERSION_INCOMPATIBLE", details: { params: { declared: "^3", current: "2.0.0" } } }))
        .toContain("^3 / 2.0.0");
    }
  } finally { selectLanguage(previous); }
});
