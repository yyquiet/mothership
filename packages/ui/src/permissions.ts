import { createContext, useContext } from "react";

/** Effective scopes supplied by the server for a single console context. */
export type Permissions = Readonly<Record<string, "all" | "organization" | "self">>;

/** Missing capabilities never enable a control or an optional query. */
export const PermissionContext = createContext<Permissions>({});

/** Returns the effective scope map. The server still validates every target and operation. */
export function usePermissions() {
  return useContext(PermissionContext);
}
