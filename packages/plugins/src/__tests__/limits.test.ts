import { expect, test } from "bun:test";
import * as inspection from "../services/archive";

test("deployment limits accept positive decimal counts up to the historical support envelope", () => {
  const read = inspection.readDeploymentLimits;
  expect(typeof read).toBe("function");
  expect(read({ MOTHERSHIP_PLUGIN_FILES: "7", MOTHERSHIP_PLUGIN_COMPRESSED_BYTES: "1024" })).toEqual({
    ...inspection.defaultArchiveLimits,
    files: 7,
    compressedBytes: 1024,
  });
  for (const value of ["0", "1.5", " 4", "0x20", "5001", ""])
    expect(() => read({ MOTHERSHIP_PLUGIN_FILES: value })).toThrow();
});
