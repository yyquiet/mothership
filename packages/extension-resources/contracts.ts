/** Frozen form labels and protocol for a single read-only text tool. */
export type ResourceDeclaration = {
  key: string;
  title: string;
  protocol: number;
  fields: Record<string, string>;
  inputs: Record<string, string>;
  tool: string;
  description: string;
};

/** Administrative projection of an active, server-owned type registration. */
export type ResourceType = ResourceDeclaration & { installationId: string; type: string; generation: string };

/** The browser supplies only form values and the registration it observed. */
export type ResourceDraft = Pick<ResourceType, "type" | "installationId" | "generation"> & { values: Record<string, string> };

/** The host freezes the type and form with every saved definition. */
export type ResourceDefinition = ResourceDraft & ResourceType;
