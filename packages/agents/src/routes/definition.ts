import { uuid } from "@mothership/publications";
import { t } from "elysia";

export const agentSchema = t.Object({
  description: t.String({ minLength: 1, maxLength: 600 }),
  instructions: t.String({ minLength: 1, maxLength: 32_000 }),
  skills: t.Optional(t.Array(uuid, { maxItems: 32, uniqueItems: true })),
  mcp: t.Optional(t.Array(uuid, { maxItems: 16, uniqueItems: true })),
  knowledge: t.Optional(t.Array(uuid, { maxItems: 16, uniqueItems: true })),
  extensionResources: t.Optional(t.Array(uuid, { maxItems: 16, uniqueItems: true })),
  pins: t.Optional(t.Object({
    skills: t.Record(uuid, uuid, { maxProperties: 32 }),
    mcp: t.Record(uuid, uuid, { maxProperties: 16 }),
    knowledge: t.Optional(t.Record(uuid, uuid, { maxProperties: 16 })),
    extensionResources: t.Optional(t.Record(uuid, uuid, { maxProperties: 16 })),
  })),
  refreshDependencies: t.Optional(t.Boolean()),
}, { additionalProperties: false });
