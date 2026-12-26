import type { ResourceAccess, ResourceScope, SystemPublicationContext, SystemPublicationDependencies } from "@mothership/publications";
import type { ResourceDependencyImpact, ResourceReference, ResourceImpactProposal } from "@mothership/publications/contracts";
import { z } from "zod";
import type { ResourceDeclaration, ResourceNavigation } from "../contracts";

// oxlint-disable-next-line no-control-regex -- 资源文本不允许 C0 控制字符。
const text = (length: number) => z.string().trim().min(1).max(length).regex(/^[^\u0000-\u001f]+$/);
const identifier = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/).refine(key => !Object.hasOwn(Object.prototype, key) && key !== "prototype");
const key = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/);
const fields = z.record(identifier, text(120)).refine(values => Object.keys(values).length <= 16);

/** Parse the declaration at installation, before importing any enterprise module. */
export const resourceDeclarationSchema = z.strictObject({
  key,
  group: key.nullable().optional(),
  icon: identifier.optional(),
  order: z.int().optional(),
  pageKey: key.optional(),
  title: text(120),
  protocol: z.int().positive(),
  storage: z.strictObject({ space: key, readAll: z.literal(true) }).optional(),
  fields, inputs: fields,
  tool: identifier,
  description: text(600),
}) satisfies z.ZodType<ResourceDeclaration>;

/** Server-only handler. The host derives all form values from the authorized version. */
export type ResourceRegistration = ResourceDeclaration & ResourceNavigation & {
  installationId: string;
  packageKey: string;
  generation: string;
  /** 保存草稿时在写入事务中核对当前代次及待生效的文件范围。 */
  canSaveDraft?(connection: Connection): Promise<boolean>;
  /** 仅执行解析可返回失联的注册项。发布鉴权通过后记录拒绝，不派发处理器。 */
  recordUnavailable?(actorId: string, requestId: string): Promise<void>;
  /** 只由受管 MCP 入口调用。绑定指纹由宿主生成，绝不传给 Worker。 */
  download?(ticket: string, binding: string, request: Request, authorize: () => Promise<void>): Promise<Response>;
  run(args: {
    definition: Record<string, string>; input: Record<string, string>; signal: AbortSignal;
    /** 仅宿主记录拒绝事件使用，不作为执行授权或 Worker 入参。 */
    actorId: string; requestId: string;
    workspace?: { binding: string; versionId: string };
    /** 宿主完成异步准备后、发送给资源处理器之前调用。不得向 Worker 暴露此回调。 */
    authorize(): Promise<void>;
  }): string | Promise<string>;
};

type Actor = SystemPublicationContext<unknown>["actor"];
type Connection = SystemPublicationDependencies["db"];

/** 管理端传入账号以检查页面权限。只有执行已发布资源时才保留因服务失联而隐藏的登记。 */
export type ResourceRegistry = (connection?: Connection, actor?: Actor, mode?: "invocation") => Promise<readonly ResourceRegistration[]>;

/** Trusted control-plane readers for the runtime and publication hooks. */
export type ExtensionResourceDependencies = SystemPublicationDependencies & {
  registry: ResourceRegistry;
  access: ResourceAccess;
  /** 经运行凭据解析的云端实例或本地绑定与凭据代次，没有此信息不能授予文件能力。 */
  runtimeReference?(request: Request): string | null | undefined;
  dependencyReferences?(actor: Actor, versionIds: readonly string[], connection?: Connection): Promise<ResourceReference[]>;
  dependencyImpact?(actor: Actor, kind: "extensionResource", versionIds: readonly string[], proposal: ResourceImpactProposal): Promise<ResourceDependencyImpact[]>;
  authorizeAgent(scope: ResourceScope, agentVersionId: string, versionId: string): Promise<boolean>;
};
