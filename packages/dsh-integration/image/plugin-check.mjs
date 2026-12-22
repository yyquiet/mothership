import { validName, validVersion } from "@mothership/plugins/inspection";
import { join } from "node:path";
import { publicPluginDiagnostic } from "@mothership/plugins/diagnostics";
import { publicPluginLocation } from "@mothership/plugins/sensitive-path";
import { createPackager } from "./plugin-packager.mjs";
import { inspectionReasons, reasonKey } from "./plugins/failures.mjs";
import { readInspectionLimits } from "./app-export/runtime.mjs";
import guidance from "./locales/diagnostics-en.json" with { type: "json" };
import messages from "./locales/en.json" with { type: "json" };

export function workbenchPackager(ctx, authorizeRead) {
  return createPackager({
    workspace: process.env.MOTHERSHIP_RESOURCE_TOKEN_FILE ? process.cwd() : "/data/workspace",
    home: process.env.DSH_HOME || "/data/home",
    profile: ctx.profileContext.dir,
    installed: () => ctx.pluginManager.listBundles(),
    readLimits: readInspectionLimits,
    authorizeRead,
  });
}

/** Use only the inspector's public vocabulary. In particular never expose a sensitive path, even in repair guidance. */
export function inspectionFailure(error) {
  const code = ["ELOOP", "ENOTDIR"].includes(error?.code) ? "unsafe-file" : error?.code;
  if (!reasonKey(inspectionReasons, code)) return;
  const result = { code };
  if (code !== "sensitive-file") {
    const diagnostic = publicPluginDiagnostic(error.diagnostic);
    const location = publicPluginLocation(error.location);
    if (diagnostic) result.diagnostic = diagnostic;
    if (location) result.location = location;
  }
  return result;
}

/** No distribution action is available through this model-facing adapter. */
export async function checkProject(pack, { projectId, target }, signal) {
  try {
    if (typeof projectId !== "string" || projectId.length > 1024 || !/^(workspace($|\/)|installed\/)/.test(projectId))
      return { status: "unverified", error: { code: "unknown-project" } };
    const { packageName: name, packageVersion: version, size, sha256 } = await pack.preview(projectId, signal);
    const tips = {
      submission: "Review submission metadata and version before submitting.",
      standalone: "Only bundle defaults travel. Configure models and external services after deployment.",
    };
    return {
      status: "passed",
      name,
      version,
      size,
      sha256,
      ...(Object.hasOwn(tips, target) && { hint: tips[target] }),
    };
  } catch (error) {
    const failure = inspectionFailure(error);
    if (!failure || ["limits-unavailable", "unknown-project", "source-changed", "pack-failed"].includes(failure.code))
      return { status: "unverified", error: failure ?? { code: "operation-failed" } };
    failure.suggestion = guidance[failure.diagnostic?.rule]?.[2] ?? messages[inspectionReasons[failure.code]];
    const { name, version, size, sha256 } = error.distribution ?? {};
    return {
      status: "blocked",
      error: failure,
      ...(validName(name) &&
        validVersion(version) &&
        Number.isSafeInteger(size) &&
        /^[a-f0-9]{64}$/.test(sha256) && { name, version, size, sha256 }),
    };
  }
}

export function registerPluginCheck(ctx, defineTool) {
  ctx.tools.register(
    defineTool({
      name: "mothership_plugin_check",
      description:
        "After authorized builds, check a DSH Bundle's actual publish files offline. Does not install, upload or modify it.",
      parameters: {
        projectId: {
          type: "string",
          required: true,
          description:
            "workspace, workspace/<relative project> or installed/<native package name>. Only use authorized projects.",
        },
        target: { type: "string", enum: ["submission", "standalone"] },
      },
      output: { schema: { type: "json" }, render: (_, result) => [{ type: "text", text: JSON.stringify(result) }] },
      async execute(args, exec) {
        const signal = AbortSignal.any([exec.signal, AbortSignal.timeout(120000)]);
        const pack = workbenchPackager(ctx, async (dir) => {
          const target = await ctx.fs.resolve(join(dir, "package.json"), { signal });
          if ((await ctx.fs.stat(target, signal))?.type !== "file") throw Error("unknown-project");
        });
        return checkProject(pack, args, signal);
      },
    }),
  );
}
