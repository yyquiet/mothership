import { modelMessages } from "./errors";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { Actor } from "@mothership/identity";
import type { ResourceScope } from "@mothership/publications";
import type { ExtensionOption, OrganizationOption } from "../contracts";

/** Minimal identity directory; all account and membership reads stay inside identity. */
export interface GatewayDirectory {
  accounts(actor: Actor): Promise<{ id: string; name: string; email: string; organizations: OrganizationOption[] }[]>;
  account(id: string): Promise<{ id: string; name: string; email: string; organizations: OrganizationOption[] } | null>;
  organizations(actor: Actor): Promise<OrganizationOption[]>;
  member(scope: ResourceScope, tx?: PostgresJsDatabase): Promise<{ userId: string; generation: string; permissions?: Actor["permissions"] } | null>;
}

/** Runtime lookups preserve sandbox ownership and lease checks outside the models package. */
export interface GatewayManagement {
  secret: string;
  directory: GatewayDirectory;
  /** 传入事务时锁定指定安装，防止授权或扣费与卸载交错。 */
  extensions?(tx?: PostgresJsDatabase, ids?: string[]): Promise<(ExtensionOption & { generation: string | null })[]>;
  /** 在授权事务内通知归属包，只传变更字段，不传模型凭据。 */
  extensionAudit?(tx: PostgresJsDatabase, id: string, actorId: string, change:
    { action: "grant" | "revoke"; modelId: string } | { action: "budget" | "reset"; previous: number; budget: number; paused: boolean }): Promise<void>;
  runtimeReference(request: Request): string | null;
  runtimeScope(reference: string): Promise<ResourceScope | null>;
}

/** Safe HTTP failure owned by the model control plane. */
export class GatewayError extends Error {
  constructor(readonly status: number, readonly code: keyof typeof modelMessages | "SIGN_IN_REQUIRED",
    legacyMessage?: typeof modelMessages[keyof typeof modelMessages]) {
    super(legacyMessage ?? (code === "SIGN_IN_REQUIRED" ? "请先登录。" : modelMessages[code]));
  }
}

/** OpenAI-compatible inference failures remain separate from management API errors. */
export class GatewayInferenceError extends Error {
  constructor(readonly status: number, message: string, readonly code: string, readonly type = "access_denied") { super(message); }
}
