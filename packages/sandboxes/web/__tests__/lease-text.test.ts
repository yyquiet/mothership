import { expect, test } from "bun:test";
import { currentLanguage, selectLanguage } from "@mothership/ui/i18n";
import { leaseText } from "../types";

test("lease durations use the active language and preserve custom periods and the three-year preset", () => {
  const previous = currentLanguage();
  try {
    selectLanguage("en-US");
    expect([1, 61, 60, 120, 86400, 172800, 94608000].map(leaseText)).toEqual([
      "1 second", "61 seconds", "1 minute", "2 minutes", "1 day", "2 days", "3 years",
    ]);
    selectLanguage("zh-CN");
    expect([61, 60, 86400].map(leaseText)).toEqual(["61 秒", "1 分钟", "1 天"]);
  } finally {
    selectLanguage(previous);
  }
});
