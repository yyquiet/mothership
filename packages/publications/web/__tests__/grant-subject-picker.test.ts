import { expect, test } from "bun:test";
import { grantOptionChange, visibleGrantOptions } from "../grant-subject-picker";

const options = [
  { value: "same-name-a", label: "Research" },
  { value: "same-name-b", label: "Research" },
  { value: "subject-c", label: "Ada · Ada@Example.test" },
];

test("grant search preserves distinct IDs and matches email case-insensitively", () => {
  expect(visibleGrantOptions(options, "research").map(option => option.value)).toEqual(["same-name-a", "same-name-b"]);
  expect(visibleGrantOptions(options, "  ADA@example.test ")).toEqual([options[2]!]);
  expect(visibleGrantOptions(options, "same-name-b")).toEqual([options[1]!]);
});

test("subject status describes explicit retained, new and revoked paths", () => {
  expect(grantOptionChange(true, true)).toBe("retained");
  expect(grantOptionChange(false, true)).toBe("added");
  expect(grantOptionChange(true, false)).toBe("revoked");
  expect(grantOptionChange(false, false)).toBeUndefined();
});
