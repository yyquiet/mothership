import type { Builtin, ExtensionImpact } from "../contracts";
import type { Manifest } from "@mothership/console-sdk";
import type { Provider } from "@mothership/scheduler";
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
  db: PostgresJsDatabase;
  identity: {
    actor(headers: Headers): Promise<Actor | null>;
    membership(organizationId: string, userId: string): Promise<ExtensionMember | null>;
  };
  objectStore: ObjectStore | null;
  origin: string;
  secret: string;
  safe?: boolean;
  scheduleAvailability?: (installationId: string, available: boolean) => void;
  /** 在发布事务内准备全部任务。返回的同步函数只在提交成功后切换内存注册表。 */
  prepareSchedules?: (tx: PostgresJsDatabase, installationId: string, provider: Provider | null) => Promise<() => void>;
  schedulesReady?: (installationId: string) => boolean;
  models?: {
    chat(installationId: string, generation: string, input: ChatInput, signal: AbortSignal): Promise<{ content: string }>;
    stream(installationId: string, generation: string, input: ChatInput, signal: AbortSignal): AsyncIterable<{ content: string }>;
    uninstall(tx: PostgresJsDatabase, installationId: string, actorId: string): Promise<void>;
  };
  builtins?: () => Builtin[];
  restart?: () => void;
  impact?: (actor: Actor, installationId: string) => Promise<ExtensionImpact>;
  protocols?: (
    installationId: string,
    connection?: PostgresJsDatabase,
  ) => Promise<ReadonlyArray<Pick<Manifest["resources"][number], "key" | "protocol" | "fields" | "inputs" | "tool">>>;
}
/** 请求内的成员身份只由 identity 按会话账号和目标组织解析。 */
export type ExtensionActor = Actor & { member?: ExtensionMember };
/** Only host-authored messages cross the HTTP boundary. */
export class ExtensionError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
