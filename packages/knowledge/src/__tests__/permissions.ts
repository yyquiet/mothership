import { permissionCatalog, type Permissions } from "@mothership/authorization";

/** Platform-wide knowledge permissions for isolated tests without the identity service. */
export const knowledgePermissions: Permissions = Object.fromEntries(permissionCatalog
  .filter(({ key }) => key.startsWith("knowledge.")).map(({ key }) => [key, "all"]));
