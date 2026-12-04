import { expect, test } from "bun:test";
import { isSensitivePluginPath } from "@mothership/plugins/sensitive-path";

test("credential filenames and private configuration paths are independent of depth or case", () => {
  for (const path of [
    "src/.GIT-CREDENTIALS",
    ".config/git/credentials",
    "tmp/.ssh/config",
    "certs/signing.key",
    ".env.production",
  ]) {
    expect(isSensitivePluginPath(path)).toBe(true);
  }
  for (const path of [
    ".env.example",
    "samples/.env.template",
    "config.json",
    "src/git-credentials.md",
    "public/credentials-guide.json",
  ]) {
    expect(isSensitivePluginPath(path)).toBe(false);
  }
});
