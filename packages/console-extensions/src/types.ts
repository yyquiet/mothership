import type { Builtin, ExtensionImpact } from "../contracts";
import type { Manifest } from "@mothership/console-sdk";
import type { ChatInput } from "@mothership/console-sdk/server";
import type { Actor } from "@mothership/identity";
import type { Permissions } from "@mothership/authorization";
import type { ObjectStore } from "@mothership/oss";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";

/** 仅使用身份服务验证过的成员归属、加入代次与权限，不依赖角色名称。 */
interface ExtensionMember {
  id: string;
  organizationId: string;
  generation: string;
  permissions: Permissions;
}
/** Infrastructure retained by the application until all fibers have drained. */
export interface Dependencies {
  services?: import("./services/service-rpc").BuiltinServices[];
  db: PostgresJsDatabase;
  identity: {
    activePlatformPermission?: typeof import("@mothership/identity").activePlatformPermission;
    actor(headers: Headers): Promise<Actor | null>;
    membership(organizationId: string, userId: string): Promise<ExtensionMember | null>;
  };
  objectStore: ObjectStore | null;
  origin: string;
  secret: string;
  safe?: boolean;
  /** undefined 表示调度中心关闭或该任务未注册。 */
  scheduleEnabled?(id: string, key: string): boolean | undefined;
  models?: {
    /** 默认只查本地授权和预算配置。仅展示时传入预览期限，额外读取消费额。 */
    issues(id: string, preview?: AbortSignal): Promise<import("../contracts").ModelIssue[]>;
    chat(
      installationId: string,
      generation: string,
      input: ChatInput,
      signal: AbortSignal,
      retain?: (work: Promise<unknown>) => void,
    ): Promise<{ content: string }>;
    stream(
      installationId: string,
      generation: string,
      input: ChatInput,
      signal: AbortSignal,
      retain?: (work: Promise<unknown>) => void,
    ): AsyncIterable<{ content: string }>;
    uninstall(tx: PostgresJsDatabase, installationId: string, actorId: string): Promise<void>;
  };
  builtins?: () => Builtin[];
  restart?: () => void;
  impact?: (actor: Actor, installationId: string) => Promise<ExtensionImpact>;
  protocols?: (
    installationId: string,
    connection?: PostgresJsDatabase,
  ) => Promise<ReadonlyArray<Pick<Manifest["resources"][number], "key" | "protocol" | "fields" | "inputs" | "tool" | "storage">>>;
}
/** 请求内的成员身份只由 identity 按会话账号和目标组织解析。 */
export type ExtensionActor = Actor & { member?: ExtensionMember };
export { ExtensionError } from "./errors";
