import { agentErrorCodes } from "@mothership/agents";
import { consoleExtensionErrorCodes } from "@mothership/console-extensions";
import { schedulerErrorCodes } from "@mothership/scheduler";
import { authorizationErrorCodes } from "@mothership/authorization";
import { extensionResourceErrorCodes } from "@mothership/extension-resources";
import { identityErrorCodes } from "@mothership/identity";
import { knowledgeErrorCodes } from "@mothership/knowledge";
import { mcpErrorCodes } from "@mothership/mcp";
import { modelErrorCodes } from "@mothership/models";
import { pluginErrorCodes } from "@mothership/plugins";
import { publicationErrorCodes } from "@mothership/publications";
import { workspaceErrorCodes } from "@mothership/sandboxes";
import { skillErrorCodes } from "@mothership/skills";
import { workbenchErrorCodes } from "@mothership/workbenches";
import { updateErrorCodes } from "../workbench/cloud-update";

export const businessReasons = {
  agentErrorCodes, authorizationErrorCodes, consoleExtensionErrorCodes, schedulerErrorCodes, extensionResourceErrorCodes, identityErrorCodes,
  knowledgeErrorCodes, mcpErrorCodes, modelErrorCodes, pluginErrorCodes, publicationErrorCodes, workspaceErrorCodes, skillErrorCodes,
  workbenchErrorCodes, updateErrorCodes,
};
