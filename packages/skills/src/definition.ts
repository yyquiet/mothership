import type { Static } from "elysia";
import type { skillSchema } from "./routes/definition";

/** Published skill definition. */
export type SkillDefinition = Static<typeof skillSchema>;
