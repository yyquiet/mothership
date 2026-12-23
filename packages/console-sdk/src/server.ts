import type { Extension, InputOf, OperationOf, OutputOf } from "./declaration";

/** 仅支持纯文本；模型 UUID 由管理员授权，身份、路由与费用归属由宿主决定。 */
export interface ChatInput {
  modelId: string;
  messages: { role: "system" | "user" | "assistant"; content: string }[];
}

/** 相对当前平台的受控地址，使用时仍须携带签发入口的身份。expiresAt 为毫秒时间戳。 */
export type FileTicket = { url: string; expiresAt: number; size: number };

/** 仅能读取发布定义中指定的文件。不能用工具输入选择路径。 */
export interface ResourceFile {
  read(): Promise<string | null>;
  readBytes(): Promise<Uint8Array | null>;
  stat(): Promise<{ size: number } | null>;
  createDownloadTicket(): Promise<FileTicket>;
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
  /** 仅声明 transfers 的操作可用。上传还要求非 GET 和写权限，下载要求读权限。 */
  stat?(path: string): Promise<{ size: number } | null>;
  createUploadTicket?(path: string, size: number): Promise<FileTicket>;
  createDownloadTicket?(path: string): Promise<FileTicket>;
}

/** 仅 readAll 资源的 MCP 调用可用。路径相对于声明的文件空间，不能指定安装实例或切换空间。 */
export type ResourceStorage = Required<Pick<ExtensionStorage, "read" | "readBytes" | "list" | "stat" | "createDownloadTicket">>;

/** 只有当前调用持有代理；可选依赖没有可用实现时该属性不存在。 */
type Consumers<T extends Extension> = NonNullable<NonNullable<T["services"]>["consumes"]>;
type Providers<T extends Extension> = NonNullable<NonNullable<T["services"]>["provides"]>;
type Methods = NonNullable<NonNullable<Extension["services"]>["provides"]>[string]["methods"];
type Client<M extends Methods> = { [K in keyof M]: (input: InputOf<M[K]>, options?: { timeoutMs?: number }) => Promise<OutputOf<M[K]>> };
// 单独声明的对象可能将 true 拓宽为 boolean；只有省略标记或确定为 false 才保证有代理。
type OptionalFlag<C> = C extends unknown ? C["optional" & keyof C] : never;
export type Clients<T extends Extension> = { [K in keyof Consumers<T>]:
  Client<Consumers<T>[K]["methods"]> | (true extends OptionalFlag<Consumers<T>[K]> ? undefined : never) };
// 内置模块直接登记服务。外置入口仅保证当前功能必选的代理，可选或动态声明需先判空。
// 只有元组中确定存在的元素才算必选。普通数组可能为空，联合类型的元素也不能证明命中。
type IncludesDependency<R, D> = R extends readonly [infer First, ...infer Rest]
  ? [First] extends [D] ? true : IncludesDependency<Rest, D>
  : false;
type RequiresService<F, E, A> = E extends { feature: infer K extends keyof F }
  ? F[K] extends { requires: infer R } ? IncludesDependency<R, `services.${A & string}`> : false
  : false;
type DirectServices<T extends Extension, F, E> = {
  [A in keyof Consumers<T>]: string extends A ? never : [RequiresService<F, E, A>] extends [true] ? A : never
}[keyof Consumers<T>];
type EntryClients<T extends Extension, E> = T extends { features: infer F }
  ? Partial<Clients<T>> & Pick<Clients<T>, DirectServices<T, F, E>>
  : Clients<T>;
/** 后台逐方法授权；即便服务是必选依赖，也可能完全没有后台权限。 */
export type BackgroundClients<T extends Extension> = { [K in keyof Consumers<T>]?: Partial<Client<Consumers<T>[K]["methods"]>> };
export type ServiceActor = ({ kind: "user" } & Invocation["actor"]) | { kind: "service"; installationId: string };
export interface ServiceInvocation<T extends Extension = Extension> {
  actor: ServiceActor;
  signal: AbortSignal;
  input: Record<string, unknown>;
  services: BackgroundClients<T>;
}
// 仅允许用户发起的方法不会收到后台主体，保留其必选依赖的完整类型。
// 可选字段也可能在运行时列出后台方法，只有确定不在名单中的方法才能假定存在用户。
type BackgroundMethods<P> = P extends unknown ? Extract<P["background" & keyof P], readonly string[]>[number] : never;
export type TypedServices<T extends Extension> = { [K in keyof Providers<T>]: {
  [M in keyof Providers<T>[K]["methods"]]: (request: {
    signal: AbortSignal;
    actor: [M & BackgroundMethods<Providers<T>[K]>] extends [never] ? Extract<ServiceActor, { kind: "user" }> : ServiceActor;
    services: [M & BackgroundMethods<Providers<T>[K]>] extends [never] ? EntryClients<T, Providers<T>[K]> : BackgroundClients<T>;
    input: InputOf<Providers<T>[K]["methods"][M]>;
  }) => OutputOf<Providers<T>[K]["methods"][M]> | Promise<OutputOf<Providers<T>[K]["methods"][M]>>;
} };

/** Per-call capabilities. Secrets never enter the public configuration projection. */
export interface Invocation {
  services: Clients<Extension>;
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
export interface ScheduleInvocation<T extends Extension = Extension> extends Pick<Invocation, "models" | "storage" | "secrets" | "signal"> {
  services: BackgroundClients<T>;
  installationId: string;
  scheduleKey: string;
  runId: string;
  trigger: "scheduled" | "manual";
  scheduledAt: string;
  config: Pick<Invocation["config"], "read">;
}
type ResourceHandler<Storage> = (request: {
  definition: Record<string, string>; input: Record<string, string>; signal: AbortSignal;
  /** 工作台表单调用没有 MCP 运行身份，因此不提供文件代理。 */
  storage?: Storage;
}) => string | Promise<string>;

/** 未传入清单的旧入口保留单文件签名；使用 Activate<typeof extension> 按资源键推导。 */
export interface Contribution<Storage = ResourceFile> {
  services?: Record<string, Record<string, (request: ServiceInvocation) => unknown>>;
  schedules?: Record<string, (request: ScheduleInvocation) => void | Promise<void>>;
  handlers?: Record<string, (request: Invocation) => unknown>;
  resources?: Record<string, ResourceHandler<Storage>>;
  dispose?: () => void | Promise<void>;
}
type Activated<T extends Extension | undefined> = T extends Extension
  ? Omit<Contribution, "handlers" | "services" | "schedules" | "resources"> & ([OperationOf<T>] extends [never] ? { handlers?: never } : { handlers: Handlers<T> })
    & { resources?: { [R in NonNullable<T["contributes"]["resources"]>[number] as R["key"]]:
      ResourceHandler<R extends { storage: { readAll: true } } ? ResourceStorage : ResourceFile> } }
    & (T extends { services: { provides: object } } ? { services: TypedServices<T> } : { services?: never })
    & { schedules?: Record<string, (request: ScheduleInvocation<T>) => void | Promise<void>> }
  : Contribution;

/** 作者传入 typeof extension 校验处理器，宿主在校验输入后才使用通用分派签名。 */
export type Activate<T extends Extension | undefined = undefined> =
  (context: { installationId: string }) => Activated<T> | Promise<Activated<T>>;

/** 处理器按声明键穷举，普通返回值与流式数据块分别约束。 */
export type Handlers<T extends Extension> = {
  [O in OperationOf<T> as O["key"]]: (request: Omit<Invocation, "input" | "services"> & { input: InputOf<O> } &
    (O extends { stream: true } ? {} : { services: EntryClients<T, O> })) =>
    O extends { stream: true } ? AsyncIterable<OutputOf<O>> : OutputOf<O> | Promise<OutputOf<O>>;
};
