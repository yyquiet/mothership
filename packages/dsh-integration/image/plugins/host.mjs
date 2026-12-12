import { publicPluginLocation } from "@mothership/plugins/sensitive-path";
import { publicCompositionIssues, publicPluginDiagnostic } from "@mothership/plugins/diagnostics";
import { TypertRemoteService } from "@deepseek-ai/dsh-typert-protocol";
import { createPackager } from "../plugin-packager.mjs";

import { runtimeClient } from "./runtime.mjs";
import { InstallHost, installService } from "./install-host.mjs";

const service = "mothershipPluginAuthor",
  pkg = "@mothership/dsh-plugins";
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const classifications = new Set([
  "source-changed",
  "unknown-project",
  "unsafe-file",
  "sensitive-file",
  "archive-limit",
  "open-dependency",
  "pack-failed",
  "missing-entry",
  "manifest",
  "install-script",
  "reserved",
  "dsh-version",
  "archive-path",
  "archive-type",
]);
export const inject = ["typert", "pluginManager", "profileContext"];

/** Native RPC returns classified errors only. Requests and single-use credentials are never logged or persisted. */
class AuthorHost extends TypertRemoteService {
  constructor(ctx) {
    super(ctx, service);
    this.jobs = new Map();
    this.pack = createPackager({
      readLimits: (signal) => runtimeClient(signal).limits(),
      installed: () => ctx.pluginManager.listBundles(),
      profile: ctx.profileContext.dir,
      origin: process.env.MOTHERSHIP_RESOURCE_ORIGIN,
    });
    ctx.effect(() => () => {
      for (const controller of this.jobs.values()) controller.abort();
    });
  }
  async invoke(input) {
    if (!uuid.test(input?.requestId)) return { error: "invalid-request" };
    if (input.method === "cancel") {
      this.jobs.get(input.requestId)?.abort();
      return { ok: null };
    }
    if (this.jobs.has(input.requestId) || this.jobs.size >= 4) return { error: "busy" };
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(120_000)]);
    this.jobs.set(input.requestId, controller);
    try {
      let value;
      switch (input.method) {
        case "limits":
          value = await this.pack.limits(signal);
          break;
        case "projects":
          value = await this.pack.projects();
          break;
        case "directories":
          value = await this.pack.directories(input.directoryId);
          break;
        case "find-projects":
          value = await this.pack.findProjects(input.directoryId);
          break;
        case "provenance":
          value = await this.pack.provenance(input.sources, signal);
          break;
        case "source":
          value = await this.pack.source(input.projectId, signal);
          break;
        case "compose":
          value = await this.pack.compose(input.composition, signal);
          break;
        case "preview":
          value = await this.pack.preview(input.projectId, signal);
          break;
        case "upload":
          value = input.composition ? await this.pack.uploadComposition(input.composition, input.expected, input.auth, signal) : await this.pack.upload(input.projectId, input.expected, input.auth, signal);
          break;
        case "reconcile":
          value = await this.pack.reconcile(input.auth, signal);
          break;
        default:
          return { error: "invalid-request" };
      }
      return { ok: value };
    } catch (error) {
      const code = ["ELOOP", "ENOTDIR"].includes(error?.code) ? "unsafe-file" : error?.code;
      return {
        error: classifications.has(code) ? code : "operation-failed",
        location:
          classifications.has(code) && code !== "sensitive-file" ? publicPluginLocation(error.location) : undefined,
        issues: publicCompositionIssues(error?.issues),
        status: Number.isInteger(error?.status) ? error.status : undefined,
        diagnostic: classifications.has(code) && code !== "sensitive-file" ? publicPluginDiagnostic(error.diagnostic) : undefined,
      };
    } finally {
      this.jobs.delete(input.requestId);
    }
  }
}

/** Registers the native author and installation Remotes using the pinned DSH Host invocation contract. */
export function apply(ctx) {
  ctx.plugin(AuthorHost);
  ctx.plugin(InstallHost);
  ctx.effect(() =>
    ctx.typert.register({
      package: pkg,
      face: "host",
      schemas: [],
      model: { services: [], events: [], objects: [] },
      invocations: [service, installService].map((service) => ({
        id: pkg + "#" + service + "/invoke",
        service,
        namespace: service,
        method: "invoke",
        invocation: { kind: "direct" },
        parameters: [{ name: "input", wire: "input", source: "json", codec: { mode: "src-json" } }],
        result: { mode: "src-json" },
      })),
    }),
  );
}
