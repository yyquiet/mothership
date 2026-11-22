import type { Static } from "elysia";
import type { agentSchema } from "./routes/definition";

/** Published agent definition. */
export type AgentDefinition = Static<typeof agentSchema>;
