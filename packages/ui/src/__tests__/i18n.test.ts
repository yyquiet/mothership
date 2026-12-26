import { afterEach, expect, test } from "bun:test";
import { ApiError, ApiProtocolError } from "@mothership/api/client";
import { errorMessage, failureMessage } from "../i18n/errors";
import { createTranslations, defaultLanguage, languages, resolveLanguage, translate, translations } from "../i18n/registry";
import chinese from "../i18n/locales/zh-CN";
import english from "../i18n/locales/en-US";

afterEach(async () => { await translations.changeLanguage(defaultLanguage); });

test("explicit preference wins, invalid storage falls back to browser preferences and then Chinese", () => {
  expect(resolveLanguage("zh-CN", ["en-US"])).toBe("zh-CN");
  expect(resolveLanguage("en-US", ["zh-CN"])).toBe("en-US");
  expect(resolveLanguage("unknown", ["en-GB"])).toBe("en-US");
  expect(resolveLanguage(null, ["de", "en"])).toBe("en-US");
  expect(resolveLanguage(null, ["fr-FR"])).toBe("zh-CN");
  expect(resolveLanguage(null, [])).toBe("zh-CN");
});

test("registering a partial third language translates existing keys and falls back per message", () => {
  const packs = [...languages, {
    code: "fr-FR", name: "Français", locale: languages[0].locale,
    messages: { identity: { welcomeBack: "Bon retour", password: "" } },
  }];
  const instance = createTranslations(packs, resolveLanguage(null, ["fr-CA"], packs));
  expect(instance.t("identity.welcomeBack")).toBe("Bon retour");
  expect(instance.t("identity.password")).toBe("密码");
  expect(instance.t("common.cancel")).toBe("取消");
  expect(instance.t("errors.PERMISSION_DENIED")).toBe("没有操作权限");
});

test("shipping catalogs have matching nonempty messages and interpolation variables", () => {
  const params = (value: string) => (value.match(/{{\w+}}/g) ?? []).sort();
  expect(Object.keys(english).sort()).toEqual(Object.keys(chinese).sort());
  for (const module of Object.keys(chinese) as (keyof typeof chinese)[]) {
    const zh: Record<string, string> = chinese[module];
    const en: Record<string, string> = english[module];
    for (const [key, value] of Object.entries(zh)) {
      expect(value.trim(), module + "." + key).toBeTruthy();
      expect(en[key]?.trim(), module + "." + key).toBeTruthy();
    }
    for (const [key, value] of Object.entries(en)) {
      const base = key.replace(/_one$/, "");
      expect(Object.hasOwn(zh, base), module + "." + key).toBe(true);
      expect(params(value), module + "." + key).toEqual(params(zh[base]));
      expect(value, module + "." + key).not.toMatch(/[一-龥]/);
    }
  }
});

test("invitation messages stand alone and retry counts only describe successful items", () => {
  const en = createTranslations(languages, "en-US");
  expect(en.t("identity.signInAfterRegistration")).toBe("Sign in with your invited email and new password.");
  expect(en.t("identity.signInWithoutOrganization")).toBe("You haven’t joined an organization yet. Sign in with your invited email and new password.");
  expect(en.t("skills.keptSuccessfulItemsShowingNewResults", { count: 1 })).toBe("Kept 1 successful item. Showing new results for failed items only.");
  expect(en.t("skills.keptSuccessfulItemsShowingNewResults", { count: 2 })).toBe("Kept 2 successful items. Showing new results for failed items only.");
});

test("grant summaries distinguish one subject from several", () => {
  const en = createTranslations(languages, "en-US");
  expect(en.t("publications.selectedOrganizations", { count: 1 })).toBe("1 selected organization");
  expect(en.t("publications.selectedUsers2", { count: 1 })).toBe("1 selected user");
  expect(en.t("publications.selectedOrganizations", { count: 2 })).toBe("2 selected organizations");
  expect(en.t("publications.selectedUsers2", { count: 2 })).toBe("2 selected users");
});

test("pending extension changes use the count and the active language", async () => {
  expect(translate("extensions.pendingRestarts", { count: 1 })).toBe("1 项变更待重启");
  await translations.changeLanguage("en-US");
  expect(translate("extensions.pendingRestarts", { count: 1 })).toBe("1 change pending restart");
  expect(translate("extensions.pendingRestarts", { count: 2 })).toBe("2 changes pending restart");
});

test("live language changes reformat errors and preserve specific server messages", async () => {
  const error = new ApiError(409, "账号已变更", "ACCOUNT_CHANGED", "unit-test");
  expect(errorMessage(error)).toContain("其他标签页");
  await translations.changeLanguage("en-US");
  expect(errorMessage(error)).toContain("another tab");
  expect(error.requestId).toBe("unit-test");
  expect(errorMessage(new ApiError(403, "没有操作权限", "PERMISSION_DENIED"))).toBe("Permission denied");
  expect(errorMessage(new ApiError(409, "邀请已过期", "CONFLICT"))).toBe("邀请已过期");
  expect(errorMessage(new ApiError(409, "Unknown detail", "NEW_CODE"))).toBe("Unknown detail");
  expect(errorMessage(new ApiProtocolError(200))).toContain("Invalid API response (200)");
  expect(errorMessage(new TypeError("Failed to fetch"))).toContain("Network request failed");
  expect(translate("identity.userCount", { count: 1 })).toBe("1 user");
  expect(translate("identity.userCount", { count: 2 })).toBe("2 users");
  expect(translate("console.continueAs", { account: "Ada & Lee" })).toBe("Continue as Ada & Lee");
});

test("missing auth messages use the current language and preserve known error codes", async () => {
  const gateway = new ApiError(502, "");
  const unknown = new ApiError(503, "", "UNKNOWN_AUTH_FAILURE");
  const denied = new ApiError(403, "", "PERMISSION_DENIED");
  expect(errorMessage(gateway)).toBe("请求失败 (502)");
  expect(errorMessage(unknown)).toBe("请求失败 (503)");
  expect(errorMessage(denied)).toBe("没有操作权限");
  await translations.changeLanguage("en-US");
  expect(errorMessage(gateway)).toBe("Request failed (502)");
  expect(errorMessage(unknown)).toBe("Request failed (503)");
  expect(errorMessage(denied)).toBe("Permission denied");
});

test("plugin review distinguishes publication failures by status in both languages", async () => {
  const failure = (status: number, message: string) => new ApiError(status, message, "PUBLICATION_CONFLICT");
  const denied = failure(403, "没有操作权限");
  const changed = failure(409, "资源状态已变化");
  const invalid = failure(422, "请求参数无效");
  const unavailable = failure(503, "服务暂不可用");
  const specific = failure(503, "Dependency catalog unavailable");
  expect(errorMessage(denied)).toBe("没有操作权限");
  expect(errorMessage(changed)).toBe("发布状态已变化，请重新检查并确认。");
  expect(errorMessage(invalid)).toBe("发布检查未通过，请核对固定依赖版本和插件信息。");
  expect(errorMessage(unavailable)).toBe("服务暂不可用");
  expect(errorMessage(specific)).toBe(specific.message);
  await translations.changeLanguage("en-US");
  expect(errorMessage(denied)).toBe("Permission denied");
  expect(errorMessage(changed)).toBe("Publication status changed. Check and confirm again.");
  expect(errorMessage(invalid)).toBe("Publication check failed. Verify pinned dependencies and plugin details.");
  expect(errorMessage(unavailable)).toBe("Service temporarily unavailable");
  expect(errorMessage(specific)).toBe(specific.message);
});

test("storage restrictions do not block switching within a tab", async () => {
  const { selectLanguage, startLanguageSync } = await import("../i18n");
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  const element = { lang: "" };
  const browser = new EventTarget();
  Object.defineProperty(browser, "localStorage", { get() { throw new Error("Storage disabled"); } });
  Object.defineProperty(globalThis, "window", { configurable: true, value: browser });
  Object.defineProperty(globalThis, "document", { configurable: true, value: { documentElement: element } });
  try {
    const stop = startLanguageSync();
    selectLanguage("en-US");
    expect(translate("common.cancel")).toBe("Cancel");
    expect(element.lang).toBe("en-US");
    selectLanguage("invalid");
    expect(element.lang).toBe("en-US");
    stop();
  } finally {
    if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
    else Reflect.deleteProperty(globalThis, "window");
    if (originalDocument) Object.defineProperty(globalThis, "document", originalDocument);
    else Reflect.deleteProperty(globalThis, "document");
  }
});

test("record and API errors interpolate only the registered fields at render time", async () => {
  const record = { code: "SKILL_PACKAGE_LIMIT", message: "safe", details: { params: {
    maxFiles: 1000, maxBytes: 50 * 1024 ** 2, lng: "zh-CN", defaultValue: "secret", interpolation: { prefix: "x" },
  } } };
  const api = new ApiError(413, "safe", "SKILL_BATCH_LIMIT", "batch", { params: { limit: 27, lng: "zh-CN" } });
  expect(failureMessage(record)).toContain("50 MiB");
  expect(errorMessage(api)).toContain("27 个");
  await translations.changeLanguage("en-US");
  expect(failureMessage(record)).toBe("Each Skill can contain up to 1,000 files totaling up to 50 MiB.");
  expect(errorMessage(api)).toBe("You can upload up to 27 skills at a time.");
  expect(failureMessage({ ...record, details: { params: { maxFiles: 10 } } })).toBe("safe");
  expect(failureMessage({ ...record, details: { params: { maxFiles: 10, maxBytes: { token: "secret" } } } })).toBe("safe");
  expect(failureMessage({ message: "legacy detail" })).toBe("legacy detail");
  expect(failureMessage({ code: "NEW_CODE", message: "legacy detail" })).toBe("legacy detail");
  expect(errorMessage(new ApiError(500, "secret", "SKILL_BATCH_LIMIT"))).not.toContain("secret");
});

test("numeric limits select singular forms before formatting localized numbers", async () => {
  const message = (code: string, limit: number) => failureMessage({ code, details: { params: {
    limit, maxFiles: limit, maxBytes: 1048576, count: limit === 1 ? 2 : 1,
  } } });
  expect(message("SKILL_BATCH_LIMIT", 1)).toBe("一次最多上传 1 个 Skill");
  await translations.changeLanguage("en-US");
  for (const [code, noun] of [
    ["SKILL_BATCH_LIMIT", "skill"], ["SKILL_PACKAGE_LIMIT", "file"], ["ACCOUNT_SESSION_LIMIT", "account"],
    ["DIRECTORY_RELATION_LIMIT", "membership check"], ["MCP_FIELD_LIMIT", "setting"],
    ["MCP_TEST_PAGE_LIMIT", "page"], ["MCP_TEST_TOOL_LIMIT", "tool"],
  ]) {
    expect(message(code, 1)).toMatch(new RegExp("1 " + noun + "\\b"));
    expect(message(code, 1000)).toContain("1,000 " + noun + "s");
  }
  expect(message("SKILL_PACKAGE_LIMIT", 1)).toContain("1 MiB");
});

test("structured subtypes preserve the primary code and avoid mixing old-language text", async () => {
  const error = new ApiError(409, "原节点", "NO_ELIGIBLE_NODE", "trace", { params: { reason: "NODE_COMPUTE" } });
  expect(errorMessage(error)).toContain("计算容量");
  await translations.changeLanguage("en-US");
  expect(errorMessage(error)).toContain("compute capacity");
  expect(errorMessage(error)).not.toContain("原节点");
  expect(error.code).toBe("NO_ELIGIBLE_NODE");
});

test("切换语言时保留服务依赖链，不展示未经校验的服务诊断", async () => {
  const services = "reports → notify → reports";
  const detail = (value: string) => failureMessage({ code: "EXTENSION_SERVICE_CYCLE", details: { params: { services: value } } });
  for (const [language, text] of [["zh-CN", "循环依赖"], ["en-US", "Circular service dependency"]] as const) {
    await translations.changeLanguage(language);
    expect(detail(services)).toContain(text);
    expect(detail(services)).toContain(services);
    expect(detail("private/key")).not.toContain("private");
  }
});

test("Unsupported archive formats preserve rebuild instructions on upload and startup", async () => {
  const api = new ApiError(422, "legacy", "EXTENSION_SDK_ARCHIVE_FORMAT", "trace");
  for (const [language, hint] of [["zh-CN", "重新打包"], ["en-US", "Rebuild"]] as const) {
    await translations.changeLanguage(language);
    expect(errorMessage(api)).toContain(hint);
    expect(errorMessage(api)).toContain("SDK");
    expect(failureMessage({ code: "EXTENSION_SDK_ARCHIVE_FORMAT" })).toBe(errorMessage(api));
  }
});
