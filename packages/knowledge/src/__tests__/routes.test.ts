import { knowledgePermissions } from "./permissions";
import { expect, test } from "bun:test";
import { createKnowledgeRoutes } from "../routes/knowledge";
import type { KnowledgeDependencies } from "../types";
import type { createKnowledgeService } from "../services/knowledge";
import type { createKnowledgeRuntime } from "../services/runtime";
function plugin(consoleOrigin?: string) {
  const deps = { consoleOrigin, identity: { actor: async () => ({ userId: "admin", email: "admin@example.test", platformAdmin: true, permissions: knowledgePermissions }) } } as unknown as KnowledgeDependencies;
  return createKnowledgeRoutes(deps, { native: async () => ({ url: "https://native.example/platform/knowledge-bases" }) } as unknown as ReturnType<typeof createKnowledgeService>, {} as ReturnType<typeof createKnowledgeRuntime>);
}
test("management write trusts only the explicitly configured console origin across an internal API proxy", async () => {
  const app = plugin("https://console.example");
  const send = (origin: string) => app.handle(new Request("http://internal-api:13000/api/knowledge/native", { method: "POST", headers: { Origin: origin, "Content-Type": "application/json" } }));
  expect((await send("https://console.example")).status).toBe(200);
  expect((await send("https://evil.example")).status).toBe(403);
  expect((await send("http://internal-api:13000")).status).toBe(403);
});

test.each([["{", 400], ["{}", 422]])("knowledge rejects invalid input %s", async (body, status) => {
  const response = await plugin().handle(new Request("http://localhost/api/knowledge", {
    method: "POST", headers: { Origin: "http://localhost", "Content-Type": "application/json" }, body,
  }));
  expect(response.status).toBe(status);
});
