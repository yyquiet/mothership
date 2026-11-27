import type { Actor } from "@mothership/identity";
import { createSystemPublications, PublicationError, type ResourceScope, type SystemPublicationDependencies } from "@mothership/publications";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { McpTestReport, McpTestStage, McpTestStages } from "../../contracts";
import { connectMcp, discoverTools, McpUpstreamError } from "../adapters/streamable-http";
import type { createMcpSandboxLeases } from "../adapters/tool-sandbox";
import { isManaged, prepareConfig, summarize, type McpDefinition, type McpDraft } from "../definition";
import type { createMcpRepository } from "../repositories/mcp";
import { mcpSecrets } from "./secrets";

const testTimeout = 65_000;
const missingConfig = () => new PublicationError(409, "MCP connection needs to be configured");
const staleTest = () => new PublicationError(409, "MCP draft or test changed; reload and retry");
const noop = () => undefined;

/** Owns online configuration revisions, test attempts and platform/dependency queries. */
export function createMcpService(deps: SystemPublicationDependencies & { secret: string; runnerImage: string },
  repo: ReturnType<typeof createMcpRepository>, leases: ReturnType<typeof createMcpSandboxLeases>) {
  const secrets = mcpSecrets(deps.secret);
  const store = createSystemPublications<McpDraft, McpDefinition>({
    ...deps, kind: "mcp",
    async prepareDraft(input, { resourceId, revision, entry, connection }) {
      if (!("transport" in input)) throw new PublicationError(422, "MCP connection settings are invalid");
      const candidate = entry?.draft?.definition;
      const active = entry?.versions.find(version => version.id === entry.currentVersionId)?.definition;
      const previousReference = candidate && "configId" in candidate ? candidate : isManaged(active) ? active : undefined;
      const previous = previousReference ? await repo.get(previousReference.configId, connection) : null;
      if (previous && previous.resourceId !== resourceId) throw missingConfig();
      const config = prepareConfig(input, previous ? secrets.open(previous.id, previous.ciphertext) : undefined, deps.runnerImage);
      const id = crypto.randomUUID();
      await repo.put({ id, resourceId, draftRevision: revision, ciphertext: secrets.seal(id, config) }, connection);
      if (candidate && "configId" in candidate) await repo.removeConfig(candidate.configId, connection);
      return { configId: id, connection: summarize(config) };
    },
    async preparePublish(draft, { resourceId, revision, connection }) {
      if (!("configId" in draft)) throw missingConfig();
      const row = await repo.lock(draft.configId, connection);
      if (!row || row.resourceId !== resourceId || row.draftRevision !== revision || row.tested?.state !== "passed" ||
        row.tested.revision !== revision) throw new PublicationError(409, "Test the current MCP draft successfully before publishing");
      return { ...draft, tools: row.tested.tools };
    },
    async validateDelete({ entry, connection }) {
      const draft = entry?.draft?.definition;
      if (draft && "configId" in draft) await repo.removeConfig(draft.configId, connection);
    },
  });

  const entry = async (actor: Actor, id: string) => {
    const value = await store.get(actor, id);
    if (!value) throw new PublicationError(404, "Resource not found");
    return value;
  };
  const versionDefinition = async (actor: Actor, id: string, versionId: string) => {
    const version = (await entry(actor, id)).versions.find(version => version.id === versionId);
    if (!version) throw new PublicationError(404, "Version not found");
    if (!isManaged(version.definition)) throw missingConfig();
    return version.definition;
  };
  async function runTest(configId: string, revision: number, field: "tested" | "diagnostic", verify: () => Promise<void>) {
    const row = await repo.get(configId);
    if (!row) throw staleTest();
    const stages: McpTestStages = { connection: "pending", initialize: "pending", discovery: "pending" };
    const base = { attemptId: crypto.randomUUID(), revision };
    const report = () => ({ ...base, stages: { ...stages }, updatedAt: new Date().toISOString() });
    if (!await repo.report(configId, field, { ...report(), state: "running" })) throw staleTest();
    // The immutable connection ID cannot change under a test; a newer attempt may supersede this result.
    await verify();
    let writes = Promise.resolve(true);
    const advance = (stage: McpTestStage) => {
      stages[stage] = "passed";
      const progress: McpTestReport = { ...report(), state: "running" };
      writes = writes.then(current => current && repo.report(configId, field, progress, base.attemptId));
      void writes.catch(noop);
    };
    const signal = AbortSignal.timeout(testTimeout);
    let connection: Awaited<ReturnType<typeof connectMcp>> | undefined;
    let result: McpTestReport;
    try {
      const config = secrets.open(configId, row.ciphertext);
      connection = await connectMcp(config, leases, signal, advance);
      const tools = await discoverTools(connection.client, config, signal);
      stages.discovery = "passed";
      result = { ...report(), state: "passed", tools };
    } catch (error) {
      const failed = error instanceof McpUpstreamError ? error : new McpUpstreamError("connection", "MCP 配置无法读取。");
      stages[failed.stage] = "failed";
      result = { ...report(), state: "failed", message: failed.message };
    } finally { await connection?.close().catch(noop); }
    await verify();
    if (!await writes || !await repo.report(configId, field, result, base.attemptId)) throw staleTest();
    return result;
  }
  function timely(report: McpTestReport | null): McpTestReport | null {
    if (report?.state !== "running" || Date.now() - Date.parse(report.updatedAt) < testTimeout + 30_000) return report;
    const stage = (Object.keys(report.stages) as McpTestStage[]).find(key => report.stages[key] === "pending") ?? "discovery";
    return { ...report, stages: { ...report.stages, [stage]: "failed" }, state: "failed", message: "MCP 测试已中断，请重试。" };
  }

  const managed = <T extends { version: { definition: unknown } }>(item: T | null): T | null =>
    item && isManaged(item.version.definition) ? item : null;
  return {
    store, entry,
    async candidateStatus(actor: Actor, id: string) {
      const draft = (await entry(actor, id)).draft;
      return draft && "configId" in draft.definition ? timely((await repo.get(draft.definition.configId))?.tested ?? null) : null;
    },
    async test(actor: Actor, id: string, revision: number) {
      const draft = (await entry(actor, id)).draft;
      if (!draft || draft.revision !== revision || !("configId" in draft.definition)) throw staleTest();
      const configId = draft.definition.configId;
      return runTest(configId, revision, "tested", async () => {
        const current = (await entry(actor, id)).draft;
        if (!current || current.revision !== revision || !("configId" in current.definition) || current.definition.configId !== configId)
          throw staleTest();
      });
    },
    async diagnose(actor: Actor, id: string, versionId: string) {
      const { configId } = await versionDefinition(actor, id, versionId);
      const row = await repo.get(configId);
      if (!row) throw missingConfig();
      return runTest(configId, row.draftRevision, "diagnostic", async () => undefined);
    },
    async diagnosticStatus(actor: Actor, id: string, versionId: string) {
      const item = (await entry(actor, id)).versions.find(version => version.id === versionId);
      if (!item) throw new PublicationError(404, "Version not found");
      return isManaged(item.definition) ? timely((await repo.get(item.definition.configId))?.diagnostic ?? null) : null;
    },
    async connection(definition: McpDefinition, resourceId: string) {
      const row = await repo.get(definition.configId);
      if (!row || row.resourceId !== resourceId) throw missingConfig();
      return secrets.open(row.id, row.ciphertext);
    },
    async publishedVersion(id: string, connection?: PostgresJsDatabase) { return managed(await store.publishedVersion(id, connection)); },
    async currentVersion(id: string, connection?: PostgresJsDatabase) { return managed(await store.currentVersion(id, connection)); },
    async publishedForResource(id: string, connection?: PostgresJsDatabase) {
      return (await store.publishedForResource(id, connection)).filter(item => managed(item));
    },
    async published(organizationId: string, id: string) {
      const item = managed(await store.publishedVersion(id));
      return item && (item.resource.organizationIds === null || item.resource.organizationIds.includes(organizationId)) ? item : null;
    },
    async visible(scope: ResourceScope, id: string) { return managed(await store.visible(scope, id)); },
    async current(scope: ResourceScope) { return (await store.current(scope)).filter(item => managed(item)); },
    async publishedTo(scope: ResourceScope) { return (await store.publishedTo(scope)).filter(item => managed(item)); },
  };
}
