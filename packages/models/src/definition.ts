import { t, type Static } from "elysia";

export const alias = t.String({ minLength: 1, maxLength: 150, pattern: "^[A-Za-z0-9_.:/-]+$" });
export const schema = t.Object({ alias, contextWindow: t.Integer({ minimum: 1024, maximum: 2_000_000 }),
  supportsImages: t.Optional(t.Boolean()) });
export type ModelDefinition = Static<typeof schema>;

export type ModelGateway = { baseURL: URL; key: string; aliases: ReadonlySet<string> };
