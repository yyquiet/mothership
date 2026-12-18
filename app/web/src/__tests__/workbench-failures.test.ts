import { afterEach, expect, test } from "bun:test";
import { currentLanguage, failureMessage, selectLanguage } from "@mothership/ui/i18n";
import { workspaceFailure, type Workspace } from "@mothership/sandboxes/web";
import { restartFeedback } from "../local-workbenches";

const original = currentLanguage();
afterEach(() => selectLanguage(original));

test("restart feedback distinguishes an unknown delivery from failure without using arbitrary diagnostic keys", () => {
  const failed = (errorCode: string | null) => restartFeedback({ status: "failed", errorCode });
  for (const [language, unknown, offline, changed, revoked, fallback] of [
    ["zh-CN", "尚未确认", "原电脑", "绑定已变化", "失效", "启动日志"],
    ["en-US", "unconfirmed", "original device", "binding changed", "expired", "startup log"],
  ] as const) {
    selectLanguage(language);
    expect(failed("RESULT_UNKNOWN")).toEqual({ type: "warning", title: expect.stringContaining(unknown) });
    expect(restartFeedback({ status: "expired", errorCode: null })).toEqual(failed("RESULT_UNKNOWN"));
    expect(failed("DSH_STATE")).toMatchObject({ type: "warning",
      title: expect.stringContaining(language === "zh-CN" ? "状态已变化" : "changed state") });
    expect(failed("NATIVE_RESTART_FAILED")?.title).toContain(fallback);
    expect(failed("DEVICE_OFFLINE")?.title).toContain(offline);
    expect(failed("DEVICE_OFFLINE")?.title).toContain(language === "zh-CN" ? "设备未连接" : "Device offline");
    expect(failed("GENERATION_CHANGED")?.title).toContain(changed);
    expect(failed("ACCESS_REVOKED")?.title).toContain(revoked);
    for (const code of [null, "ACCOUNT_CHANGED", "DSH_FAILED", "__proto__"])
      expect(failed(code)?.title).toContain(fallback);
    expect(restartFeedback({ status: "succeeded", errorCode: "RESULT_UNKNOWN" })).toBeUndefined();
  }
});

test("workspace receipts and service authentication errors follow the active language", () => {
  const failure = workspaceFailure({ errorCode: "NO_ELIGIBLE_NODE", error: "安全原文",
    details: { params: { reason: "NODE" } } } as Workspace);
  const auth = { code: "WORKBENCH_UPSTREAM_AUTH_FAILED", status: 502 };
  const cleanup = { code: "SANDBOX_CLEANUP_NODE_CHANGED" };
  selectLanguage("zh-CN");
  expect(failureMessage(failure)).toContain("原数据节点");
  expect(failureMessage(auth)).toContain("服务凭据");
  expect(failureMessage(cleanup)).toContain("清理期间");
  selectLanguage("en-US");
  expect(failureMessage(failure)).toContain("original data node");
  expect(failureMessage(auth)).toContain("service credentials");
  expect(failureMessage(cleanup)).toContain("during cleanup");
});

test("rejected workspace creates retain distinct bilingual guidance", () => {
  for (const [code, reason, zh, en] of [
    ["NO_ELIGIBLE_NODE", "NODE_SLOTS", "实例名额", "instance slots"],
    ["NO_ELIGIBLE_NODE", "NODE_RESOURCES", "可用资源", "insufficient resources"],
    ["SANDBOX_IMAGE_PULL_FAILED", undefined, "拉取镜像", "pull the image"],
    ["SANDBOX_START_FAILED", undefined, "启动沙盒", "start the sandbox"],
  ] as const) {
    const failure = { code, details: { params: { reason } } };
    selectLanguage("zh-CN");
    expect(failureMessage(failure)).toContain(zh);
    selectLanguage("en-US");
    expect(failureMessage(failure)).toContain(en);
  }
});
