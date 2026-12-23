/** Frozen form labels and protocol for a single read-only text tool. */
export type ResourceDeclaration = {
  key: string;
  title: string;
  protocol: number;
  /** 随发布版本冻结，不能把已授权的单文件静默升级为整空间。 */
  storage?: { space: string; pathField: string } | { space: string; readAll: true };
  fields: Record<string, string>;
  inputs: Record<string, string>;
  tool: string;
  description: string;
};

/** Navigation belongs to the current registration, never to a frozen release. */
export type ResourceNavigation = {
  group?: string | null;
  icon?: string;
  order?: number;
  pageKey?: string;
  /** 仅携带所属分组的译文，资源可见不代表有权读取同包页面的词典。 */
  groups?: { key: string; title: string; icon?: string; order?: number; locales?: Record<string, Record<string, string>> }[];
};

/** Immutable compatibility requirements without template content or grants. */
export type ResourceProtocol = Pick<ResourceDeclaration, "key" | "protocol" | "tool" | "fields" | "inputs" | "storage">;

/** Administrative projection of an active, server-owned type registration. */
export type ResourceType = ResourceDeclaration & ResourceNavigation & { installationId: string; type: string; generation: string };

/** The browser supplies only form values and the registration it observed. */
export type ResourceDraft = Pick<ResourceType, "type" | "installationId" | "generation"> & { values: Record<string, string> };

/** The host freezes the type and form with every saved definition. */
export type ResourceDefinition = ResourceDraft & ResourceDeclaration;
