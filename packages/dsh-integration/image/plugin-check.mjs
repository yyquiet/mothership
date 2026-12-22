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
export async function checkProject(pack, { projectId, target }, signal, cwd) {
  try {
    if (typeof projectId !== "string" || projectId.length > 1024 || !/^(workspace($|\/)|installed\/)/.test(projectId))
      return { status: "unverified", error: { code: "unknown-project" } };
    const { packageName: name, packageVersion: version, size, sha256 } = await pack.preview(pack.sessionProject(projectId, cwd), signal);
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
            "workspace = current session folder. Use workspace/<relative project> or installed/<native package name>. Only use authorized projects.",
        },
        target: { type: "string", enum: ["submission", "standalone"] },
      },
      output: { schema: { type: "json" }, render: (_, result) => [{ type: "text", text: JSON.stringify(result) }] },
      async execute(args, exec) {
        const signal = AbortSignal.any([exec.signal, AbortSignal.timeout(120000)]);
        const pack = workbenchPackager(ctx, async (dir) => {
          const target = await ctx.fs.resolve(join(dir, "package.json"), { signal });
          if ((await ctx.fs.stat(target, signal))?.type !== "file") throw Object.assign(Error("unknown-project"), { code: "unknown-project" });
        });
        return checkProject(pack, args, signal, exec.agent.session.header.cwd);
      },
    }),
  );
}

/** Tool arguments never choose the owner, browser, upload method or approval. */
export function registerSubmissionTools(ctx, defineTool) {
  const editable = {
    projectId: { type: "string", description: "Existing workspace[/project] relative to the current session folder, or installed/package Bundle." },
    sources: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          projectId: { type: "string", required: true },
          entryIds: { type: "array", items: { type: "string" }, required: true },
        },
      },
      description: "For composition only. Use exact authorized component IDs.",
    },
    name: { type: "string" },
    notes: { type: "string" },
    changes: { type: "string" },
    packageName: { type: "string" },
    packageVersion: { type: "string", description: "Only for composition. Never auto-increment." },
  };
  const current = { id: { type: "string", required: true }, revision: { type: "number", required: true } };
  for (const [action, parameters, description] of [
    [
      "open",
      editable,
      "Open the author's right sidebar and prepare a new submission. Include known sources, changes and notes. Reuses an existing draft.",
    ],
    [
      "get",
      { packageName: editable.packageName },
      "Read current draft or look up a submission target without opening or changing a draft.",
    ],
    [
      "update",
      { ...current, ...editable, replaceField: { type: "string", enum: ["name", "notes", "changes", "packageVersion"] } },
      "Fill missing fields. Use replaceField only for a single explicit author request.",
    ],
    ["check", current, "Repack and check the current draft. No edits, upload, approval or submission."],
  ]) {
    ctx.tools.register(
      defineTool({
        name: "mothership_submission_" + action,
        description,
        parameters,
        output: { schema: { type: "json" }, render: (_, result) => [{ type: "text", text: JSON.stringify(result) }] },
        async execute(input, exec) {
          const args = Object.fromEntries(
            Object.keys(parameters)
              .filter((k) => Object.hasOwn(input, k))
              .map((k) => [k, input[k]]),
          );
          const signal = AbortSignal.any([exec.signal, AbortSignal.timeout(120000)]);
          const service = ctx.get("mothershipSubmissionDrafts");
          if (!service) return { status: "unavailable" };
          if (
            (args.packageName !== undefined && !validName(args.packageName)) ||
            (args.packageVersion !== undefined && !validVersion(args.packageVersion)) ||
            (args.projectId !== undefined && args.sources !== undefined) ||
            (args.sources !== undefined &&
              (!Array.isArray(args.sources) ||
                !args.sources.length ||
                args.sources.length > 32 ||
                args.sources.some(
                  (row) =>
                    !Array.isArray(row?.entryIds) ||
                    !row.entryIds.length ||
                    row.entryIds.some((id) => typeof id !== "string" || !id),
                ))) ||
            Object.entries({ name: 120, notes: 2000, changes: 512 }).some(
              ([key, max]) =>
                args[key] !== undefined &&
                (typeof args[key] !== "string" || !args[key].trim() || Array.from(args[key]).length > max),
            )
          )
            return { status: "invalid" };
          const ids = args.sources?.map((row) => row.projectId) ?? (args.projectId === undefined ? [] : [args.projectId]);
          if (new Set(ids).size !== ids.length || JSON.stringify(args).length > 14000) return { status: "invalid" };
          if (ids.some((id) => typeof id !== "string" || !/^(workspace($|\/)|installed\/)/.test(id)))
            return { status: "invalid" };
          // Reauthorize the real, pinned project at every pack, including browser-selected references.
          const authorize = async (dir) => {
            signal.throwIfAborted();
            const file = await ctx.fs.resolve(join(dir, "package.json"), { signal });
            if ((await ctx.fs.stat(file, signal))?.type !== "file")
              throw Object.assign(Error("unknown-project"), { code: "unknown-project" });
          };
          return service.run(exec.agent.session.id, exec.callId, action, args, signal, authorize, exec.agent.session.header?.cwd);
        },
      }),
    );
  }
}
