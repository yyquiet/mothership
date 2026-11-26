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
│   ├── arch/                      # 当前真实架构与模块边界
│   ├── developer/                 # 开发、测试、模块创建规范
│   ├── operations/                # 部署、升级、迁移、备份、排障
│   └── design/                    # 尚未完成或待评审的设计，不是真相来源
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
| `identity` | 拥有账号、姓名与密码修改、邀请、组织和成员关系；提供当前组织与角色的可信查询。平台用户管理、组织管理和成员管理都属于此包 | Better Auth、PostgreSQL |
| `ui` | 浏览器专用主题、品牌和页面组件；根 Provider 统一控制登录、邀请、后台、成员入口及浮层，遵循[界面规范](../developer/ui-guidelines.md) | React、Ant Design、Ant Design Icons |
| `sandboxes` | 拥有成员工作台、目录与挂载适配、数据清理意图和回执、内置池策略；判断成员可访问哪个实例，区分计算资源状态与 DSH 就绪 | opensandbox-cluster，通过包内 HTTP 客户端 |
| `publications` | 拥有资源 ID、不可变发布版本、受众和成功的发布操作记录；功能包负责各自定义校验和授权接入 | PostgreSQL |
| `models` | 拥有可分配模型、模型的发布范围和企业模型调用授权。供应商配置和密钥仍由网关管理 | LiteLLM，通过包内适配 |
| `skills` | 拥有 Skill 定义和文本制品校验 | 通过 publications 读写版本、受众和文本制品 |
| `mcp` | 拥有企业 MCP 目录、发布范围、调用授权和上游连接；上游服务凭据留在平台侧 | 批准的远程 Streamable HTTP 服务 |
| `agents` | 拥有 Agent 定义校验和发布流程，按模型、Skill、MCP 的当前权限校验依赖；发布 Agent 不会授予依赖 | 通过公开接口读取其他资源，不读它们的表 |
| `dsh-integration` | 把已授权的成员配置转换为 DSH profile、Skill 文件和 Agent preset；管理默认镜像定义及版本兼容验证。确有缺口时才在这里加 DSH 插件 | DSH 发布版本与官方插件；不引入 DSH 源码依赖 |
| `opensandbox-cluster` | 独立服务，拥有节点、资源池、容量、租期与到沙盒的传输；保留自己的锁文件、SQLite 迁移和镜像构建 | OpenSandbox Server；由 `sandboxes` 经服务 API 调用，不从 Mothership 导入或挂载 |

## 运行与依赖边界

- 控制层服务端使用 TypeScript、Bun、Elysia、OpenAPI、PostgreSQL、Drizzle 和 Better Auth；管理后台使用 React、Vite、TanStack Router/Query 和 Ant Design。
- 应用显式装配各功能包。跨包业务调用走公开入口，由应用传入依赖；浏览器只导入浏览器入口。数据库连接与统一迁移由应用管理，每张业务表由一个功能包拥有。
- 成员工作台通过独立的 HTTP / WebSocket 入口接入原生 DSH，应用核验浏览器身份、组织、成员与沙盒归属。Cluster 管理节点、资源池和沙盒生命周期，控制层通过服务 API 调用。
- 平台服务和 DSH 分开运行。DSH 的版本适配、企业资源清单和镜像集成由 `dsh-integration` 负责；企业上游密钥留在控制层与网关侧。
- Cluster 保持业务无关。工作台目录、数据清理、内置容量与租期策略由 `sandboxes` 经通用 API 适配，不进入 Cluster 的表、任务或专用接口。具体约束见[独立基础服务边界](../developer/development.md#independent-services)。

模块装配、服务端分层、资源 ID 和测试约定见[开发规范](../developer/development.md)，运行配置见[部署与运维](../operations/deployment.md)。

## 邀请与成员

账号在平台内共享，成员关系归属组织。系统管理员在「用户管理」中查看全部已注册账号、系统角色和全部组织关系，包括未加入组织、成员停用及组织停用的情况；组织管理员只能在「成员管理」中管理本组织成员。平台用户管理不受当前组织选择影响，相关 API 独立校验系统管理员权限。

系统管理员可邀请新用户仅注册账号，或在接受邀请时同时加入一个启用的组织并获得指定的组织角色。仅注册的账号为普通用户，登录后可修改姓名和密码，加入组织后使用工作台。已有账号可以接受加入其他组织的邀请。生成邀请时，服务端拒绝重复邀请已有成员和同一用途的有效待接受邀请；已停用的成员应在成员列表恢复。

邀请页面通过有效令牌预览受邀邮箱、可选组织与账号状态：新用户创建账号，已有账号登录后加入组织，已登录受邀账号可直接确认加入。切换账号保留邀请链接，不需要另开标签页。邀请有效期为 72 小时，撤回后立即失效；停用组织中的待接受邀请仍可由系统管理员撤回。创建账号、可选成员关系和消费邀请在同一事务内完成。

## 工作台生命周期与运行资源

工作台的数据目录、持久化边界、布局版本和迁移约束见[成员工作台持久化存储](workspace-storage.md)。

组织成员由 identity 管理。停用及移出在成员事务内通过 app 装配的接口记录工作台操作意图。sandboxes 在事务外联系 Cluster 并对账。移出保留原成员关系标识；同一账号重新加入本组织后可显式恢复已有工作台。只有确认原实例退出、原节点 UUID 目录清理成功后才删除工作台记录。

每次加入组织生成新的 `generation`。成员列表返回该值，移出请求必须携带确认时看到的代次；服务端持有组织锁时比较，避免旧请求误删重新加入的成员。对于已由 Cluster 释放的实例，控制层持久记录实例、原生实例、节点和池标识；Cluster 在同一事务中核对并清除匹配的释放历史，重复清理不会影响其他绑定。

sandboxes 聚合工作台和 Cluster 的运行清单，向系统管理员提供平台级资源池、节点与实例视图。默认数量池和节点在控制层只读。自建资源池按实例数量或节点 CPU、内存和存储预留调度；保留、停止与清理中的数据占用原节点存储。运行中的配置变更先验证再记录候选值，经重启确认后生效。原生 DSH 的就绪状态由工作台网关单独诊断。
