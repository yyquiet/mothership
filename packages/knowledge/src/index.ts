import { createWeKnoraEngine } from "./adapters/weknora";
import { createWeKnoraMcp } from "./adapters/mcp";
import { createKnowledgeRepository } from "./repositories/knowledge";
import { createKnowledgeRoutes } from "./routes/knowledge";
import { createKnowledgeService } from "./services/knowledge";
import { createKnowledgeRuntime } from "./services/runtime";
import type { KnowledgeDependencies } from "./types";

export type { KnowledgeDependencies, WeKnoraConfig } from "./types";
export { createKnowledgeNativeGateway } from "./native-gateway";

/** Assembles optional knowledge management, live engine reads and an independently authorized MCP endpoint. */
export function createKnowledgeModule(deps: KnowledgeDependencies) {
  const engine = deps.config ? createWeKnoraEngine(deps.config) : null;
  const service = createKnowledgeService(deps, createKnowledgeRepository(deps.db), engine);
  const runtime = createKnowledgeRuntime(deps, service, engine, createWeKnoraMcp(deps.config));
  const plugin = createKnowledgeRoutes(deps, service, runtime);
  const { list, grantScope, currentVersion, publishedVersion, publishedForResource, visible, policyVisible, current, publishedTo, reconcile } = service;
  return { plugin, list, grantScope, currentVersion, publishedVersion, publishedForResource, visible, policyVisible, current, publishedTo, reconcile, close: runtime.close, service };
}

export { knowledgeErrorCodes } from "./types";
