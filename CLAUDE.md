# Mothership 协作说明

Mothership 是基于原生 DeepSeek Harness 的企业 Agent 控制层。改动前先读 [目录架构](docs/arch/architecture.md)，找到该能力归属的包。

## 版本管理与兼容性

- `stable` 为稳定发布分支，`main` 为开发集成分支。设计、开发和代码审查均以最新 `origin/stable` 为向后兼容基准。
- 优先采用简单、直接的实现。兼容设计应有明确依据，如已发布版本、实际外部依赖或用户需求，避免预防性兼容和过度设计。
- 尚未进入 `stable` 的功能默认无需向后兼容，优先直接重构，同步更新调用方、测试和文档，及时清理失效实现，避免不必要的兼容层和过渡逻辑。
- 已进入 `stable` 的数据库迁移禁止改写。未发布的迁移默认保留原有文件和执行顺序，变更优先追加新迁移。仅在用户明确要求时，才可压缩、合并或改写未发布的迁移，并说明对本地开发数据库的影响和升级方式。保证全新安装及从 `stable` 正常升级。
- 所有破坏性变更均须在 Commit 和 PR 标题中使用 `!` 标记，并说明影响范围及升级方式，无论是否已进入 `stable`。

## 开发与协作规范

- `app/` 负责启动、基础设施、公共布局和显式装配。内置业务在 [business-plugins.ts](app/server/business-plugins.ts) 用 Cordis 登记依赖、Elysia 路由、任务与清理。功能包自组装，跨包走参数和公开入口。页面及权限元数据分别登记到 [business-pages.tsx](app/web/src/business-pages.tsx) 和 [business-navigation.ts](app/web/src/business-navigation.ts)。
- 企业定制先查[控制台扩展](docs/arch/console-extensions.md)，优先使用 [SDK 与开发指南](docs/developer/console-plugin-development.md) 和 [控制台开发 Skill](skills/mothership-console-plugin-development/SKILL.md)。原生 DSH 应用继续走工作台插件投稿。新增扩展点须验证权限拒绝、停用、代次切换和兼容性，能力状态只在专题维护。
- 扩展管理在「控制台扩展」下。由 SDK 清单声明分组，按账号可见贡献生成导航。新资源按类型提供独立页面，保存即生效的业务可用普通页面连接自有服务。手动重启是默认路径。卸载须先停用并重启，保留数据和授权。改动相关行为时验证旧包、直达链接、清理失败重试及重装。
- 功能包的 `src/index.ts` 只装配和导出。HTTP 放 `routes/`，业务规则放 `services/`，自有数据的读写放 `repositories/`；按实际职责建目录。详见[服务端分层](docs/developer/development.md#server-layers)。
- 跨包只通过公开入口调用，禁止引用别包内部路径或直接读写别包表。前端不能导入服务端模块。优先复用现有组件和维护良好的依赖，避免为未来产品版本预建框架。
- 控制层所有页面遵循[界面规范](docs/developer/ui-guidelines.md)，统一使用 `@mothership/ui` 的共享主题（默认深绿、暖白，支持部署级品牌）、品牌与页面组件。颜色只在 `packages/ui/src/theme.ts` 定义，CSS 用 `--ms-*`，组件用语义状态。不在功能页创建私有主题。界面改动运行 `bun run check:ui` 并检查桌面、手机和浮层。DSH 仅由 `dsh-integration` 的外观插件映射共享主题与品牌，保留上游结构、交互和折叠按钮。独立 Cluster 运维页保持上游样式。
- **国际化是界面开发的必交项。** 新增或修改控制台、内置功能和 DSH 企业界面时，同步提供简体中文和英文。导航、状态、按钮、占位符、校验、错误、通知、弹窗、空态和无障碍标签等可见文案禁止硬编码。控制台通过 `@mothership/ui/i18n` 的 `useT()` 或 `translate()` 在渲染或调用时翻译，同步维护 `zh-CN`、`en-US` 词典。禁止在模块初始化时缓存译文。翻译内置角色和枚举，保留用户输入、自定义名称、品牌及业务标识原文。详见[控制台国际化](docs/developer/ui-guidelines.md#控制台国际化)。
- DSH 企业界面通过 `dsh-integration` 复用原生 Locale 服务和 `zh`、`en` 词典，遵循[工作台语言](packages/dsh-integration/README.md#工作台语言)约定。复用[浏览器语言偏好与双向同步](docs/arch/architecture.md#控制台与工作台语言同步)，不新增偏好存储键、数据库字段或接口。界面改动运行 `bun run check:i18n`（已纳入 `bun run typecheck`），实测中英文即时切换、桌面和手机布局及浮层，确认长文案不遮挡操作，路由、输入和筛选保持不变。
- 控制台二次确认统一垂直居中。业务弹窗继承共享 `ThemeProvider` 的居中默认值。
- Mothership 的资源表统一以 `id` 为主键，API 用同一个 `id` 定位和返回资源。业务唯一字段和外部系统 ID 单独保存。详见[资源 ID 规范](docs/developer/development.md#resource-ids)。
- 新增或修改 HTTP 接口及调用方时，必须遵循 [HTTP API 契约](docs/developer/development.md#http-api)。自有接口采用 REST 风格，控制台用 `/api/...`，独立升级的控制台扩展、DSH 和本地启动器用 `/api/v1/...`，第三方预留 `/api/open/v1/...`。普通 JSON 通过 `@mothership/api` 统一处理成功、分页、字符串错误码和请求追踪，禁止自行包装。协议例外须明确范围、理由并补测试。
- 新增或修改用户可见失败时，先读[业务错误码与公开参数](docs/developer/development.md#business-errors)和[错误展示](docs/developer/ui-guidelines.md#failure-display)。请求异常、批量单项失败、测试报告、后台任务与历史记录都适用。先查[业务码清单](app/server/__tests__/error-catalog.ts)，语义一致就复用。新码按“业务对象_失败原因”在所属包声明，经公开入口登记。保留既有码、HTTP 状态、权限及恢复语义。动态值只通过白名单 `details.params` 传递，禁止透传异常或敏感信息。
- 控制台同步维护 `packages/ui/src/i18n/locales/{zh-CN,en-US}/errors.json` 和参数测试，保存结构化错误与真实追踪编号，渲染时再格式化。禁止按中英文描述控制鉴权或重试，禁止切换语言重放请求。兼容未知码与旧记录。运行 `bun run check:api`、`bun run check:i18n` 和受影响测试，交付时列出码、参数、翻译、检查结果和未验项。DSH、启动器及 Cluster 还须遵循各自的原生协议、语言资源和独立检查。

- 服务端按稳定码和白名单参数传递失败，翻译由客户端完成。禁止在服务端按语言切换错误文案或为同一失败维护双语字符串。启动、迁移、部署、打包命令输出 `[错误码] 安全英文诊断`，保留退出状态。配置校验在 [operator-errors.ts](app/server/operator-errors.ts) 登记原因，调用点只传码和受控字段名。测试覆盖语言环境变化与脱敏。
- 接口变更须同步更新调用方和契约测试，提交前运行 `bun run check:api`（已纳入 `bun run typecheck`）及受影响的业务测试。新增模块或独立网关路由时，确认 [接口清单测试](app/server/__tests__/api-inventory.test.ts) 已覆盖。
- 使用 TypeScript strict 和 ESM。外部输入在 HTTP、配置或外部服务边界校验。注释解释原因和约束，导出接口清楚说明调用约定。
- 测试文件统一放在对应模块的 `__tests__/` 目录，禁止与业务 TS 文件混放，也不使用 `tests/` 等其他测试目录名。测试专用夹具和辅助代码一并放入 `__tests__/`；跨包集成测试放在应用侧的 `__tests__/`。
- 新增或修改受控操作时遵循 [RBAC + ACL 开发规范](docs/developer/development.md#authorization)。权限点在 [permissions.ts](packages/authorization/src/permissions.ts) 登记，角色与权限映射只在 [roles.yaml](packages/authorization/config/roles.yaml) 维护。业务代码通过统一鉴权接口检查具体动作，禁止按角色名或管理员标志放行。
- 服务端核验当前身份、组织、成员与目标归属。使用企业资源还须检查资源 ACL、版本状态和固定依赖，管理员也不例外。前端按服务端返回的能力展示入口，不能代替服务端鉴权。详见[成员与授权](docs/arch/authorization.md)。
- 敏感配置不得进入仓库、客户端、日志或成员的 DSH 沙盒。
- 控制台、工作台、沙盒回连和浏览器集成的部署地址统一走 [内网 HTTP 策略](docs/developer/development.md#internal-http)。只向功能包传入已核验的具体地址。请求来源、回调和权限仍精确校验。
- [OpenSandbox Cluster 本地源码](packages/opensandbox-cluster/UPSTREAM.md) 保持独立部署、独立锁文件，由控制层经服务 API 调用。DSH 使用原生 Web 和执行引擎，版本适配放在 `packages/dsh-integration/`。不改 DSH 源码，不另做会话 UI。
- OpenSandbox Cluster 必须保持业务无关，只提供通用资源池、节点、沙盒、租期和传输能力。工作台目录与挂载约定、数据清理任务及状态、内置池策略和 DSH 专属协议适配由 `sandboxes` 等控制层功能包负责，禁止写入 Cluster 的接口、表或实现。详见[独立基础服务边界](docs/developer/development.md#independent-services)。
- 首期使用邀请制账号；企业 MCP 由平台托管。成员可在自己的 DSH 接入第三方资源，个人接入不改变企业资源权限。
- `docs/arch/` 记录当前真实架构与模块边界；`docs/developer/` 记录开发、测试和模块创建规范；`docs/operations/` 记录部署、升级、迁移、备份和排障；`docs/design/` 仅保存尚未完成或待评审的设计，不是真相来源。实现落地后，将有效结论同步到对应的当前文档，详见[文档维护规则](docs/README.md)。
- superpowers 生成的设计、计划等文档统一留在 `docs/superpowers/`，由 Git 忽略，不纳入提交，也不作为当前架构或开发规范的依据。已有跟踪文件停止跟踪并保留本地副本。
- 先运行受影响的测试和检查；跨包改动验证端到端行为。权限改动覆盖拒绝访问场景，沙盒改动覆盖重复操作与失败恢复。文档只列已存在的命令，并随包职责或接口变化更新。
