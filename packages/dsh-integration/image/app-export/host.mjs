import { TypertRemoteService } from "@deepseek-ai/dsh-typert-protocol";
import { validName } from "@mothership/plugins/inspection";
import { requestTrace } from "../api.mjs";
import { buildStandaloneArchive, projectStandaloneBrand, standaloneDescriptor } from "../standalone.mjs";
import { createLedger } from "../plugin-ledger.mjs";
import { inspectionFailure, workbenchPackager } from "../plugin-check.mjs";
import { runtimeClient } from "../plugins/runtime.mjs";
import { createSources } from "./sources.mjs";
import { createExportHost } from "./jobs.mjs";

const service = "mothershipAppExport";
const pkg = "@mothership/dsh-app-export";
const methods = new Set(["projects", "preview", "release", "prepare", "unprepare", "progress", "cancel"]);
const failures = new Set([
  "OPERATION_BUSY",
  "APP_EXPORT_BUNDLE_LIMIT",
  "APP_EXPORT_SOURCE_CHANGED",
  "APP_EXPORT_SIZE_LIMIT",
  "VALIDATION_FAILED",
]);
export const inject = ["typert", "pluginManager", "profileContext"];

class ExportHost extends TypertRemoteService {
  constructor(ctx) {
    super(ctx, service);
    const sources = createSources({
      pack: workbenchPackager(ctx),
      ledger: createLedger(),
      installed: () => ctx.pluginManager.listBundles(),
      profile: ctx.profileContext.dir,
      runtime: runtimeClient,
    });
    this.jobs = createExportHost({
      sources,
      descriptor: standaloneDescriptor,
      projectBrand: projectStandaloneBrand,
      build: buildStandaloneArchive,
    });
    ctx.effect(() => () => this.jobs.dispose());
  }
  async invoke(input) {
    if (
      !methods.has(input?.method) ||
      Object.hasOwn(input, "handoff") ||
      typeof input.binding !== "string" ||
      !input.binding
    )
      return { error: "invalid-request" };
    try {
      return { ok: (await this.jobs[input.method](input)) ?? null };
    } catch (error) {
      const issue = inspectionFailure(error);
      return {
        error: issue?.code ?? (failures.has(error?.code) ? error.code : "operation-failed"),
        requestId: requestTrace(error?.requestId),
        ...(validName(error?.packageName) && { packageName: error.packageName }),
        ...(issue && { issue }),
      };
    }
  }
}

export function apply(ctx) {
  ctx.plugin(ExportHost);
  ctx.effect(() =>
    ctx.typert.register({
      package: pkg,
      face: "host",
      schemas: [],
      model: { services: [], events: [], objects: [] },
      invocations: [
        {
          id: pkg + "#" + service + "/invoke",
          service,
          namespace: service,
          method: "invoke",
          invocation: { kind: "direct" },
          parameters: [{ name: "input", wire: "input", source: "json", codec: { mode: "src-json" } }],
          result: { mode: "src-json" },
        },
      ],
    }),
  );
}
