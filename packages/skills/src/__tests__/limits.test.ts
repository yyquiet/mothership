import { expect, test } from "bun:test";
import { SkillLimitError, skillFailure } from "../errors";

test("limit diagnostics retain only the fields for the selected code", () => {
  const input = { maxBytes: 2097152, maxFiles: 7, secret: "hidden" };
  const error = new SkillLimitError("SKILL_PACKAGE_LIMIT", input);
  expect(error.status).toBe(413);
  expect(error.message).toContain("7 个文件和 2 MiB");
  expect(skillFailure(error, "inspect")).toEqual({ code: "SKILL_PACKAGE_LIMIT", error: error.message,
    details: { params: { maxBytes: input.maxBytes, maxFiles: 7 } } });
  expect(new SkillLimitError("SKILL_BATCH_LIMIT", { limit: 3 }).params).toEqual({ limit: 3 });
  expect(new SkillLimitError("SKILL_FILE_SIZE_LIMIT", { maxBytes: 5 }).params).toEqual({ maxBytes: 5 });
});

// These invalid pairings must fail at compile time, even when passed via a variable.
function _checkInvalidLimits() {
  // @ts-expect-error Package limits require a file count.
  new SkillLimitError("SKILL_PACKAGE_LIMIT", { maxBytes: 1 });
  // @ts-expect-error The batch count is not a byte limit.
  new SkillLimitError("SKILL_BATCH_LIMIT", { maxBytes: 1 });
  const mixed = { maxFiles: 1, maxBytes: 2 };
  // @ts-expect-error ZIP limits do not accept a per-package file count.
  new SkillLimitError("SKILL_ZIP_SIZE_LIMIT", mixed);
}
