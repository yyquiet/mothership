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
