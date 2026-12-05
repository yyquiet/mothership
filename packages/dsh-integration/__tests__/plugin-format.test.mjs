import { expect, test } from "bun:test";
import { formatPluginSize } from "../image/plugins/format.mjs";

test("submission capacities use readable MB and GB instead of raw byte counts", () => {
  expect(formatPluginSize(104857600)).toBe("100 MB");
  expect(formatPluginSize(268435456)).toBe("256 MB");
  expect(formatPluginSize(52428800)).toBe("50 MB");
  expect(formatPluginSize(1610612736)).toBe("1.5 GB");
});

test("small files and unavailable sizes remain meaningful", () => {
  expect(formatPluginSize(524288)).toBe("512 KB");
  expect(formatPluginSize(128)).toBe("128 B");
  expect(formatPluginSize(0)).toBe("0 B");
  expect(formatPluginSize(undefined)).toBe("—");
  expect(formatPluginSize(Number.NaN)).toBe("—");
});
