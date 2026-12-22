import { expect, test } from "bun:test";
import { projectErrorParams } from "../error-params";
import { classify } from "../routes";

test("export files stream only on the two download paths", () => {
  for (const prefix of ["/api", "/api/v1/workbench"]) {
    expect(classify(prefix + "/app-exports/:id/download", "GET")).toBe("binary");
    expect(classify(prefix + "/app-exports/:id", "GET")).not.toBe("binary");
    expect(classify(prefix + "/app-exports/:id/download", "POST")).not.toBe("binary");
  }
});
test("exposes only positive export limits", () => {
  for (const [code, field] of [["APP_EXPORT_BUNDLE_LIMIT","limit"],["APP_EXPORT_SIZE_LIMIT","maxBytes"],["APP_EXPORT_QUOTA_EXCEEDED","maxBytes"]] as const) {
    expect(projectErrorParams(code, { limit: 50, maxBytes: 50, path: "secret" })).toEqual({ [field]: 50 });
    expect(projectErrorParams(code, { [field]: -1 })).toBeUndefined();
  }
});
