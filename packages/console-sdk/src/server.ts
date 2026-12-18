import type { Extension, InputOf, OperationOf, OutputOf } from "./declaration";

/** 仅支持纯文本；模型 UUID 由管理员授权，身份、路由与费用归属由宿主决定。 */
export interface ChatInput {
  modelId: string;
  messages: { role: "system" | "user" | "assistant"; content: string }[];
}

/** 相对路径限定在当前安装实例。跨版本共享，文件格式和访问范围由扩展维护。 */
export interface ExtensionStorage {
  /** 按 UTF-8 读取；文件不存在时返回 null。 */
  read(path: string): Promise<string | null>;
  readBytes(path: string): Promise<Uint8Array | null>;
  exists(path: string): Promise<boolean>;
  /** 递归列出目录内相对于安装根的文件路径；省略目录表示整个空间。 */
  list(directory?: string): Promise<string[]>;
  /** 写入或覆盖，单文件不超过 16 MiB。GET 操作不能写入或删除。 */
  write(path: string, data: string | Uint8Array): Promise<void>;
  delete(path: string): Promise<void>;
}

/** Per-call capabilities. Secrets never enter the public configuration projection. */
export interface Invocation {
  /** 仅组织操作携带服务端核实的组织、成员及加入代次，不能从 input 推断身份。 */
  actor: { userId: string; organizationId?: string; memberId?: string; generation?: string };
  input: Record<string, unknown>;
  signal: AbortSignal;
  /** 仅对声明 storage 的服务端操作开放，操作结束后失效。 */
  storage?: ExtensionStorage;
  /** 仅声明 models 的 POST 操作和定时任务可用，生命周期与本次操作一致。 */
  models?: {
    chat(input: ChatInput): Promise<{ content: string }>;
    /** 仅至少一个用途声明 stream: true 时提供。停止交付后，上游已接受的请求仍可能计费。 */
    stream?(input: ChatInput): AsyncIterable<{ content: string }>;
  };
  /** 同一次调用共用当前作用域的配置与密钥快照，平台 PUT 写入的新修订对后续调用可见。 */
  config: {
    read(): Promise<{ revision: number; values: Record<string, unknown>; configured: string[]; pending: string[] }>;
    update(expectedRevision: number, patch: Record<string, unknown>): Promise<number>;
  };
  /** 仅按需读取本次授权范围内的扩展密钥，不下发宿主凭据。 */
  secrets: { get(key: string): Promise<string | undefined> };
}
/** 后台任务没有用户身份，手动触发者只记入平台审计。返回前须等待全部业务操作，并响应取消。 */
export interface ScheduleInvocation extends Pick<Invocation, "models" | "storage" | "secrets" | "signal"> {
  installationId: string;
  scheduleKey: string;
  runId: string;
  trigger: "scheduled" | "manual";
  scheduledAt: string;
  config: Pick<Invocation["config"], "read">;
}
/** Only declared handlers and tools may be returned by activate. */
export interface Contribution {
  schedules?: Record<string, (request: ScheduleInvocation) => void | Promise<void>>;
  handlers?: Record<string, (request: Invocation) => unknown>;
  resources?: Record<
    string,
    (request: { definition: Record<string, string>; input: Record<string, string>; signal: AbortSignal }) => string | Promise<string>
  >;
  dispose?: () => void | Promise<void>;
}
type Activated<T extends Extension | undefined> = T extends Extension
  ? Omit<Contribution, "handlers"> & ([OperationOf<T>] extends [never] ? { handlers?: never } : { handlers: Handlers<T> })
  : Contribution;

/** 作者传入 typeof extension 校验处理器，宿主在校验输入后才使用通用分派签名。 */
export type Activate<T extends Extension | undefined = undefined> =
  (context: { installationId: string }) => Activated<T> | Promise<Activated<T>>;

/** 处理器按声明键穷举，普通返回值与流式数据块分别约束。 */
export type Handlers<T extends Extension> = {
  [O in OperationOf<T> as O["key"]]: (request: Omit<Invocation, "input"> & { input: InputOf<O> }) =>
    O extends { stream: true } ? AsyncIterable<OutputOf<O>> : OutputOf<O> | Promise<OutputOf<O>>;
};
