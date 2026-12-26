import type { BrowserApi } from "@mothership/ui";

export type ExampleState = "ready" | "empty" | "loading" | "failure" | "restricted" | "long";

/** This entry has no reference to the account client. Unexpected operations must never reach a server. */
export function sampleApi(state: ExampleState): BrowserApi {
  const organizations = ["Kepler", "Vega"].map(id => ({ id, name: id, active: true }));
  const users = [{ id: "u1", name: "Nova", email: "nova@example.test", active: true }];
  const testedAt = "2026-12-23T00:00:00Z";
  const resources = (state === "empty" ? [] : ["Odyssey", "Helios", "Gemini", "Discovery", "Pioneer", "Voyager", "Apollo", "Juno", "Galileo", "Cassini", "Mariner", "Artemis"]).map((name, i) => {
    const id = `example-${i}`, key = name.toLowerCase();
    if (state === "long") name = name.repeat(14);
    const failed = i === 3;
    const definition = { tools: [{ name: "lookup" }, { name: "list" }], transport: "http", url: "https://example.test", headers: {}, format: 1, files: [{ path: "SKILL.md", size: 128 }, { path: "references/guide.md", size: 512 }], description: `${name} · ${key}`, instructions: `# ${name}`, skills: [], mcp: [] };
    return { id, key, name, alias: key, enabled: i !== 1, revision: 2, grantRevision: 2, organizationIds: ["Kepler"], userIds: [] as string[],
      hasApiKey: true, activeRevision: i === 1 ? null : failed || i === 0 ? 1 : 2, testStatus: i === 1 ? "untested" : failed ? "failed" : "verified", testedAt, lastError: null,
      testResult: i === 1 ? null : failed
        ? { ok: false, testedAt, checks: [{ id: "connection", status: "failed", code: "MODEL_CONFIGURATION_FAILED" }] }
        : { ok: true, testedAt, checks: ["connection", "completion", "stream", "usage"].map(id => ({ id, status: "passed" })) },
      config: { model: key, protocol: i % 2 ? "anthropic" : "openai", contextWindow: 64000, inputCostPerMillion: 1, outputCostPerMillion: 3,
        supportsTools: false, supportsImages: false, baseURL: "https://example.test/v1" },
      currentVersionId: id, draft: null, versions: [{ id, number: 2, definition, publishedAt: testedAt, withdrawnAt: null }] };
  });
  async function handle(path: string, method = "GET", body?: unknown, signal?: AbortSignal) {
    if (state === "failure") throw { code: "INTERNAL_ERROR" };
    if (state === "loading") return new Promise<never>((_, reject) => {
      signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
    if (path === "/api/organizations") return organizations;
    if (path === "/api/grant-subjects") return { organizations, users };
    if (method === "GET" && ["/api/agents", "/api/skills", "/api/mcp"].includes(path)) return resources;
    if (method === "GET" && path === "/api/model-gateway/models") return { configured: true, models: resources, organizations, extensions: [] };
    if (path.endsWith("/sessions")) return { sessions: 0 };
    if (path.endsWith("/grant-check")) return { dependencyWarnings: [] };
    if (method === "PATCH" && path.endsWith("/organizations")) {
      const item = resources.find(r => r.id === path.split("/").at(-2));
      if (item) return Object.assign(item, body);
    }
    if (method === "GET" || path.endsWith("/impact")) return [];
    throw { code: "PERMISSION_DENIED" };
  }
  const unsupported = async (): Promise<never> => { throw { code: "PERMISSION_DENIED" }; };
  return Object.assign(async <T,>(...args: Parameters<typeof handle>) => structuredClone(await handle(...args)) as T,
    { raw: unsupported, page: unsupported, receipt: unsupported });
}
