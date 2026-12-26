import type { BasePage } from "./console-navigation";
import type { Emblem } from "@mothership/ui";

/** Only built-in business routes have a specific category mark. Extensions keep their declared icons. */
export const navigationEmblems: Partial<Record<BasePage, Emblem>> = {
  "/organizations": "organization", "/users": "user", "/members": "user", "/": "module",
  "/models": "model", "/skills": "skill", "/mcp": "mcp", "/agents": "agent",
  "/workbench": "workspace", "/model-usage": "usage", "/runtime": "workspace", "/sandbox-resources": "module",
};
