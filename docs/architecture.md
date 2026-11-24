# Mothership 目录架构

采用一个 Bun workspace：`app/` 负责进程启动和应用装配，`packages/` 下每个包负责一组完整的业务能力。保留 FenixAgent 的「宿主装配、功能就近维护」，省掉多版本产品、自动模块发现、扩展 SDK 和全局分层目录。

## 目录

```text
mothership/
├── app/                            # 一个私有 workspace：@mothership/app
│   ├── server/                     # Elysia 入口、组装、OpenAPI、数据库连接及迁移
│   │   ├── __tests__/              # 应用与跨包集成测试、测试专用夹具
│   │   └── workbench/              # DSH HTTP / WebSocket 接入和连接管理，测试放在其 __tests__/
│   └── web/                        # Vite 入口、路由树、后台布局、登录后分流
├── packages/                       # 功能包平铺：@mothership/<name>
│   ├── identity/                   # 登录、邀请、组织、成员、组织角色
│   ├── ui/                         # 共享主题、品牌、页面组件与基础样式
│   ├── sandboxes/                  # 成员沙盒分配、生命周期、归属检查
│   ├── publications/              # 资源版本、发布范围和发布记录
│   ├── models/                     # 网关模型目录、组织授权与模型发布
│   ├── skills/                     # Skill 包上传、校验、发布与分发
│   ├── mcp/                        # 企业 MCP 登记、测试、发布、托管调用
│   ├── agents/                     # Agent 定义、版本、受众与依赖校验
│   ├── dsh-integration/            # DSH 镜像、profile、插件和兼容性适配
│   └── opensandbox-cluster/        # 本地源码分支，作为独立服务部署
├── docs/
│   └── architecture.md
├── package.json                    # Bun workspace：app、packages/*（排除 Cluster）
├── bun.lock
├── README.md
├── CLAUDE.md                       # 协作规则正文
└── AGENTS.md → CLAUDE.md
```

控制层 API 和独立的成员工作台入口由应用进程启动。TLS 和域名由部署入口代理；Cluster 独立运行。

## 包的职责

| 包 | 业务归属 | 外部依赖 |
| --- | --- | --- |
| `identity` | 拥有账号、邀请、组织和成员关系；提供当前组织与角色的可信查询。组织管理和成员管理都属于此包 | Better Auth、PostgreSQL |
| `ui` | 浏览器专用主题、品牌和页面组件；根 Provider 统一控制登录、邀请、后台、成员入口及浮层，遵循[界面规范](ui-guidelines.md) | React、Ant Design、Ant Design Icons |
| `sandboxes` | 拥有每个组织成员的逻辑环境、镜像分配和状态；判断成员可访问哪个实例，区分计算资源状态与 DSH 就绪 | opensandbox-cluster，通过包内 HTTP 客户端 |
| `publications` | 拥有资源 ID、不可变发布版本、受众和成功的发布操作记录；功能包负责各自定义校验和授权接入 | PostgreSQL |
| `models` | 拥有可分配模型、模型的发布范围和企业模型调用授权。供应商配置和密钥仍由网关管理 | LiteLLM，通过包内适配 |
| `skills` | 拥有 Skill 定义和文本制品校验 | 通过 publications 读写版本、受众和文本制品 |
| `mcp` | 拥有企业 MCP 目录、发布范围、调用授权和上游连接；上游服务凭据留在平台侧 | 批准的远程 Streamable HTTP 服务 |
| `agents` | 拥有 Agent 定义校验和发布流程，按模型、Skill、MCP 的当前权限校验依赖；发布 Agent 不会授予依赖 | 通过公开接口读取其他资源，不读它们的表 |
| `dsh-integration` | 把已授权的成员配置转换为 DSH profile、Skill 文件和 Agent preset；管理默认镜像定义及版本兼容验证。确有缺口时才在这里加 DSH 插件 | DSH 发布版本与官方插件；不引入 DSH 源码依赖 |
| `opensandbox-cluster` | 独立服务，拥有节点、资源池、容量、租期与到沙盒的传输；保留自己的锁文件、SQLite 迁移和镜像构建 | OpenSandbox Server；由 `sandboxes` 经服务 API 调用，不从 Mothership 导入或挂载 |

## 组装和依赖规则

1. **功能包创建内部实现，`app` 显式挂载。** 只有 HTTP 入口的功能包导出 Elysia 插件工厂；需要对其他包提供业务能力时，导出返回 `plugin` 和窄业务接口的工厂。`app/server` 注入数据库、认证等共享依赖，显式连接跨包接口，再通过 `.use()` 挂载插件。跨包依赖走普通参数，无需从 Elysia 上下文查找业务服务，也无需 manifest、生成注册表或路由槽位。比如打开工作台：`identity` 核验身份，`sandboxes` 确认归属和就绪，`app/server/workbench` 负责浏览器接入和连接撤销。
2. **一个功能包可同时拥有服务、数据和专属页面。** 从 `src/index.ts` 装配并公开服务与路由；同一包中的实现按下文分层。需要表时加 `db/schema.ts`，需要管理页面时加 `web/index.tsx`。测试文件及测试专用夹具、辅助代码统一放在对应模块的 `__tests__/` 目录，不与业务 TS 文件混放，也不使用 `tests/` 等其他测试目录名；跨包行为在 `app/server/__tests__/` 做集成验证。`app/web` 负责路由、壳和通用组件，直接挂载各包页面。组织页和成员页由同一个 `identity` 包维护。
3. **通过公开入口跨包调用，保持无环。** 例如，`agents` 向资源包查询版本和权限；资源包不会反向依赖 `agents`。需要展示「哪些 Agent 引用了这项资源」时，由应用装配 Agent 的查询和资源页面。浏览器只导入 `@mothership/<name>/web` 或明确可在浏览器使用的入口。外部适配优先放在消费它的包；实际需要替换时才提炼接口。
4. **一张表只有一个 owner。** 功能包维护自己的业务表，`app` 汇总 Drizzle schema 并统一管理迁移。跨包业务读取走公开服务。每个数据访问和外部资源调用都要在服务端核验当前组织和权限。
5. **平台和 DSH 分开运行。** 控制层使用 Bun；沙盒内使用上游 DSH 自身的运行时。DSH 侧配置和插件与控制层通过清单或服务 API 交互，不导入控制层内部代码。成员可接入个人第三方资源；用企业模型或 MCP 仍须经过平台鉴权，企业上游密钥不进成员沙盒。

<a id="server-layers"></a>

## 功能包的服务端分层

`src/index.ts` 只装配依赖、组合插件并导出公开接口。业务逻辑写在对应目录，包大小不影响这条规则。

| 目录 | 职责 |
| --- | --- |
| `src/routes/` | 注册 Elysia 路由、验证请求格式、提取调用身份、调用服务并映射 HTTP 响应。路由不查数据库或直连上游。 |
| `src/services/` | 执行业务操作、核验权限、决定状态流转，调用本包仓储、适配器或其他包的公开服务。 |
| `src/repositories/` | 读写本包拥有的数据；维护查询的组织范围、原子更新和数据库事务。仓储不依赖路由或服务。 |
| `src/adapters/` | 封装具体外部系统或协议，例如 LiteLLM、Streamable HTTP 和 OpenSandbox Cluster。 |
| `db/schema.ts` | 声明本包拥有的数据库表；迁移由 `app/drizzle/` 统一管理。 |

依赖方向是 `routes → services → repositories / adapters`，入口负责装配。按职责建立目录；没有自有数据库读写的包不建空仓储。例如 Skill 的校验在 `skills/src/services/`，通用发布接口和数据读写由 `publications` 提供，Skill 不重复实现。独立的 OpenSandbox Cluster fork 沿用其上游目录约定。

<a id="resource-ids"></a>

## 数据库与接口：资源统一用 ID

- **表主键**：每张资源表使用独立、稳定、不可变的 `id` 作为单列主键。名称、邮箱、slug 和网关模型名等业务字段按需加唯一约束，例如 `(organization_id, slug)`，不作主键。成员关系、发布版本等如果可独立引用或管理，也要有自己的 `id`；仅用于连接的内部关联表可以用复合主键。
- **接口标识**：资源响应统一返回 `id`，读取、更新、下架与删除通过该 ID 定位，例如 `GET /api/skills/:id`。关联字段使用 `organizationId`、`skillId` 等有业务含义的名称；名称和 slug 可以用于查找。服务端拿到 ID 后仍要检查当前组织、资源归属与操作权限。
- **外部 ID**：Mothership 持有自己的资源 ID。Cluster 沙盒 ID、供应商模型 ID 等单独存储，由适配层映射；已有第三方表和接口沿用其约定，不因这条规则改造上游源码。

## V1 的技术与验证顺序

- 服务端使用 TypeScript、Bun、Elysia、OpenAPI、PostgreSQL、Drizzle、Better Auth。管理后台使用 React 19、Vite、TanStack Router/Query、Ant Design。
- 先验证同一私有入口能接通 DSH Web 的 HTTP 和会话 WebSocket，并能按成员归属拒绝连接。当前 Cluster HTTP 代理不转发 WebSocket Upgrade。需要补转发时，在导入的 Cluster 服务内实现到已绑定沙盒的连接；浏览器身份、组织与成员授权仍归 Mothership。先用实际部署验证传输和撤权，再接入成员工作台。
- 再完成邀请账号 → 成员分配 → 原生 DSH 工作台，以及企业模型、Skill、MCP、Agent 的发布和使用。V1 使用一个固定版本的默认 DSH 镜像，企业 MCP 使用平台托管凭据。
