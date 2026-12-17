import { afterEach, expect, test } from "bun:test";
import { currentLanguage, failureMessage, selectLanguage, translate } from "@mothership/ui/i18n";
import { invitationAcceptanceAdvice, invitationConflict, invitationUnavailable } from "../invitation-failure";

const initial = currentLanguage();
afterEach(() => selectLanguage(initial));

test("legacy invitation denials keep localized next steps without revealing raw permission diagnostics", () => {
  const denied = Object.assign(new Error("private-marker"), { status: 403, code: "PERMISSION_DENIED", requestId: "accept" });
  const advice = invitationAcceptanceAdvice(denied)!;
  selectLanguage("zh-CN");
  expect(translate(advice)).toContain("刷新页面，重新核对邀请和当前登录账号");
  expect(translate(advice)).not.toMatch(/退出|受邀邮箱登录/);
  selectLanguage("en-US");
  expect(translate(advice)).toContain("Refresh the page and check the invitation and your current account");
  expect(translate(advice)).not.toMatch(/Sign in|Sign out/i);
  expect(failureMessage(denied)).toBe("Permission denied");
  expect(invitationUnavailable(denied)).toBe(false);
  for (const values of [{ requestId: undefined }, { code: "INVITATION_SIGN_OUT_REQUIRED" }, { code: "INVITATION_SIGN_IN_REQUIRED" }, { status: 401 }])
    expect(invitationAcceptanceAdvice(Object.assign(new Error(), denied, values))).toBeUndefined();
});

test("only definitive invitation codes end acceptance or revocation, regardless of the original text", () => {
  const error = (status: number, code?: string) => Object.assign(new Error("该邀请已过期，请联系管理员重新邀请。"), { status, code });
  for (const code of ["INVITATION_ALREADY_ACCEPTED", "INVITATION_REVOKED", "INVITATION_EXPIRED"]) {
    const conflict = error(409, code);
    const key = invitationConflict(conflict)!;
    expect(invitationUnavailable(conflict)).toBe(true);
    expect(invitationUnavailable(error(403, code))).toBe(false);
    selectLanguage("en-US");
    expect(translate(key)).toContain("Refresh the list");
    expect(failureMessage(conflict)).not.toContain("Refresh the list");
    selectLanguage("zh-CN");
    expect(translate(key)).toContain("刷新列表");
  }
  for (const code of [undefined, "CONFLICT", "ACCOUNT_BUSY", "ACCOUNT_CHANGED", "FUTURE_REASON"]) {
    const legacy = error(409, code);
    expect(invitationUnavailable(legacy)).toBe(false);
    expect(invitationConflict(legacy)).toBeUndefined();
  }
  expect(invitationUnavailable(error(404, "INVITATION_LINK_INVALID"))).toBe(true);
  expect(invitationUnavailable(error(409, "INVITATION_ROLE_UNAVAILABLE"))).toBe(true);
  expect(invitationConflict(error(409, "INVITATION_ROLE_UNAVAILABLE"))).toBeUndefined();
});

test("directory limits preserve binary units, localize counts and ignore unlisted translation options", () => {
  const original = "Legacy limit";
  const size = (maxBytes: unknown) => failureMessage({ code: "DIRECTORY_SNAPSHOT_SIZE_LIMIT", message: original,
    details: { params: { maxBytes, lng: "de", defaultValue: "private-marker" } } });
  const relations = { code: "DIRECTORY_RELATION_LIMIT", details: { params: { limit: 100000 } } };
  selectLanguage("zh-CN");
  expect(size(2097152)).toContain("不能超过 2 MiB");
  expect(failureMessage(relations)).toContain("100,000");
  selectLanguage("en-US");
  expect(size(3072)).toContain("must not exceed 3 KiB");
  expect(failureMessage(relations)).toContain("100,000 membership checks");
  for (const value of [null, -1, "2097152", 0.5]) expect(size(value)).toBe(original);
});
