import { expect, test } from "bun:test";
import { validVersion } from "../services/package-index";
import { comparePluginVersions } from "../services/version";

test("accepted plugin versions follow SemVer precedence in both directions", () => {
  const ordered = [
    "0.9.9",
    "1.0.0-1",
    "1.0.0-9007199254740992",
    "1.0.0-9007199254740993",
    "1.0.0-9007199254740993.0",
    "1.0.0-9007199254740993.9",
    "1.0.0-9007199254740993.10",
    "1.0.0-99999999999999999999999999999999999999",
    "1.0.0-A",
    "1.0.0-a",
    "1.0.0-rc.9007199254740992.final",
    "1.0.0-rc.9007199254740993.alpha",
    "1.0.0-rc.9007199254740993.beta",
    "1.0.0",
    "1.0.1-0",
  ];
  for (const [i, current] of ordered.entries()) {
    expect(validVersion(current)).toBe(true);
    expect(comparePluginVersions(current + "+build.1", current + "+build.2")).toBe(0);
    const previous = ordered[i - 1];
    if (previous) {
      expect(comparePluginVersions(current, previous)).toBeGreaterThan(0);
      expect(comparePluginVersions(previous, current)).toBeLessThan(0);
    }
  }
});
