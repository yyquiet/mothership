import { execFileSync } from "node:child_process";
import { resolveTarget } from "../../build.mjs";

const target = resolveTarget();
if (target.node !== process.versions.node) throw Error("DSH cloud Node mismatch");
execFileSync("npm", ["install", "--global", "--before=" + target.before,
  "@deepseek-ai/dsh@" + target.version, "pnpm@" + target.pnpm], { stdio: "inherit" });
