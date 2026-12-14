import { createDshIntegration, type DshResourcePreferences } from "@mothership/dsh-integration";
import { createApp } from "../app";
import type { manifestAccess } from "../workbench/manifest-access";

/** Exercise the production route with one direct MCP so a missing choice is observable. */
export function workspaceManifest(access: ReturnType<typeof manifestAccess>, preferences: DshResourcePreferences, resourceId: string) {
  const row = { resource: { id: resourceId, key: "gitlab", name: "GitLab" },
    version: { id: crypto.randomUUID(), number: 1, definition: {} } };
  const app = createApp(createDshIntegration({ access, preferences,
    models: { current: async () => [] }, skills: { current: async () => [] },
    mcp: { current: async () => [row] }, agents: { roster: async () => [] },
  }));
  return (token: string) => app.handle(new Request("http://localhost/api/v1/runtime/manifest", {
    headers: { Authorization: "Bearer " + token },
  }));
}
