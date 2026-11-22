import { t, type Static } from "elysia";

export type McpEndpoint = { url: URL; bearer?: string; organizations: ReadonlySet<string> };
export const endpoint = t.String({ pattern: "^[a-z][a-z0-9_-]{0,49}$" });
export const schema = t.Object({
  endpoint, url: t.Optional(t.String({ maxLength: 2000 })), tools: t.Optional(t.Array(t.String({ maxLength: 160 }), { maxItems: 200 })),
});
export type McpDefinition = Static<typeof schema>;
