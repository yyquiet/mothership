# Mothership 开发规范

本文规定源码开发、测试和模块创建方式。当前包职责与模块边界见[目录架构](../arch/architecture.md)，页面开发同时遵循[界面规范](ui-guidelines.md)。所有命令在仓库根目录执行。

## 本地开发

首次搭建环境、启动 API 与前端、管理本机依赖，请按[本地源码开发部署](local-deployment.md)操作。

## 测试与检查

测试文件、测试专用夹具和辅助代码统一放在对应模块的 `__tests__/` 目录，禁止与业务 TS 文件混放，也不使用 `tests/` 等其他测试目录名。跨包集成测试放在 `app/server/__tests__/`，工作台入口测试放在 `app/server/workbench/__tests__/`。

```sh
bun run lint
bun run test
bun run typecheck
bun run --cwd app build:web
```

[GitHub Actions CI](../../.github/workflows/ci.yml) 仅在创建 PR、重新打开 PR 或更新 PR 分支的提交时触发。`lint`、`typecheck`、`build-web`、`cluster` 和 4 组测试并行运行。Bun 按文件分组，组内沿用默认执行方式。每组在独立的 Runner 上安装根目录、[Cluster](../../packages/opensandbox-cluster/UPSTREAM.md) 和[本地启动器](../../packages/local-workbench-launcher/README.md#独立验证)的依赖，迁移各自的 PostgreSQL 16 测试库。所有组都通过后，汇总检查 `test` 才会通过。

CI 中所有 Bun 测试的单条默认超时为 30 秒，包括 `typecheck` 和 `cluster` 中的测试。用例单独设置的超时优先。本地 `bun run test` 仍按 Bun 默认时限运行完整套件。复现 CI 第 1 组可运行 `bun run test --shard=1/4 --timeout=30000`，其他组替换分子即可。并行复现时每组要用独立的测试库，避免共享数据干扰。需要额外外部服务的可选用例仍按下文单独运行。

`bun run lint` 用 Oxlint 检查应用、功能包、部署脚本和示例，任何警告或错误都会使检查失败。可在本地运行 `bun run lint --fix` 应用安全修复，再检查差异并运行相关测试。CI 只检查，不改写代码。Cluster 使用独立的 `bun run precheck` 覆盖 Biome、类型检查、测试和构建。

Oxlint 允许用 `using` 声明管理资源生命周期，也允许通过剩余属性解构剔除字段。仅用于编译期断言的未引用变量以 `_` 开头。需要显式匹配控制字符的输入校验可用 `oxlint-disable-next-line no-control-regex` 标注具体原因。失效的禁用注释会导致检查失败。

`typecheck` 包含 `check:ui`、`check:api` 和 `check:i18n`。接口变更须完成 [HTTP API 契约](#http-api) 中的验收。

新增或修改控制台、内置功能和 DSH 企业界面时，同一次改动交付中英文文案和受影响的回归测试。可单独运行 `bun run check:i18n` 检查硬编码、词典、默认角色、语言选择与双端同步。按[国际化验收](ui-guidelines.md#国际化验收)在实际页面切换语言，检查桌面、手机、下拉框、抽屉和弹窗，确认已输入的内容和业务操作不受影响。

数据库集成测试需要单独的空白 PostgreSQL 测试库；测试会写入账号、组织和资源，禁止指向开发或生产业务库。先迁移测试库，再运行：

```sh
DATABASE_URL='<test-postgres-url>' bun run db:migrate
MOTHERSHIP_TEST_DATABASE_URL='<test-postgres-url>' bun run test
```

将占位符替换为测试库连接地址；未设置 `MOTHERSHIP_TEST_DATABASE_URL` 时，数据库用例会跳过。测试账号需要 `CREATEDB`：全局对账与工作台夹具会创建、迁移并删除自己的临时库，避免互相读取或修改其他用例的数据。权限改动覆盖拒绝访问，沙盒改动覆盖重复操作与失败恢复，跨包改动验证端到端行为。

工作台会话恢复测试使用独立 Redis 7 实例。设置 `MOTHERSHIP_TEST_REDIS_URL` 后运行 `bun test app/server/workbench/__tests__/redis-session.test.ts`，验证网关重启后的 HTTP 和 WebSocket、原登录撤销、跨主机拒绝、固定期限及存储故障。多账号恢复测试还需设置上述 PostgreSQL 测试库。CI 已提供两种测试服务。未设置测试地址时跳过相应外部依赖用例。

安装 `agent-browser` 和其 Chromium 后，可运行 `bun app/web/src/__tests__/account-api.browser.mjs`，使用独立浏览器与临时 HTTP 服务检查普通请求并发、续期响应与账号切换的先后顺序，以及取消请求后的账号一致性；不连接业务服务。

运行 `bun run --cwd app build:web` 后，可用 `bun app/web/src/__tests__/permissions.browser.mjs` 检查只读角色、账号切换、六类授权请求与桌面和手机确认弹窗。该脚本使用本地模拟接口。

模型网关真实适配测试还需专用的 LiteLLM 1.93.0 实例（连接独立空白数据库），设置 `MOTHERSHIP_TEST_LITELLM_URL` 和 `MOTHERSHIP_TEST_LITELLM_KEY` 后执行同一个测试命令。用例会创建模型、账号和虚拟 Key，并启动受控的本地上游，不使用付费供应商。不要指向业务网关。设置 `MOTHERSHIP_TEST_LITELLM_CONTAINER` 为该专用容器名，还会通过其项目 venv 运行全局兼容回调的真实 SDK 测试，所有上游请求由 MockTransport 截获，不产生供应商费用。资源管理测试会启动独立 Cluster，首次运行前执行 `bun install --frozen-lockfile --cwd packages/opensandbox-cluster`。

OpenSandbox Cluster 使用独立的依赖、锁文件和检查命令，见[上游维护说明](../../packages/opensandbox-cluster/UPSTREAM.md)。DSH 镜像的真实运行时测试见[镜像说明](../../packages/dsh-integration/README.md)。

默认测试包含身份与 OIDC、Skill ZIP/目录和原始文件、MCP HTTP 及本地 stdio 子进程、可选知识库的假 HTTP 上游、Agent 固定依赖和工具沙盒适配。知识库测试不调用付费 Embedding，也不依赖已部署的 WeKnora；真实适配验收只使用新建 QA 空库，结束后清理自建资料。本地 stdio 用例需要可执行的 `node`。真实工具节点测试另外设置 `MOTHERSHIP_MCP_LIVE_CLUSTER_URL`、`MOTHERSHIP_MCP_LIVE_CLUSTER_KEY`、`MOTHERSHIP_MCP_LIVE_POOL`、`MOTHERSHIP_MCP_LIVE_IMAGE`，然后运行 `bun run test`。只使用专用的 `usage:tool` 池，事先将匹配源码的 runner 镜像导入该节点；用例会创建和回收真实沙盒。资源数据与运行边界见[系统资源](../arch/system-resources.md)。

<a id="http-api"></a>

## HTTP API 契约

新增或修改自有 HTTP 接口时必须遵循 REST 约定，按调用方的发布周期选择路径。普通资源用小写短横线和复数名词，路径参数与 JSON 字段用 camelCase。GET 查询、POST 创建、PUT 整体替换、PATCH 局部更新、DELETE 删除。发布、审查、重启等操作使用 `POST /资源/:id/动作`。保留资源修订号与业务幂等键。

| 调用方 | 路径 |
| --- | --- |
| 同步发布的控制台 | `/api/...`，不加版本。工作台资源用 `/api/workspace-resources`，工具沙盒资源用 `/api/sandbox-resources` |
| 独立升级的组件 | 控制台域的 `/api/v1/extensions/...`、`/api/v1/runtime/...`、`/api/v1/local-workbenches/...`，工作台域的 `/api/v1/workbench/...` |
| 第三方系统 | 预留 `/api/open/v1/...`，当前没有开放业务接口 |

普通 JSON 使用 HTTP 状态表达结果。成功返回 `{ data, requestId }`，新建用 201，异步受理用 202，其余用 200。无返回值时 data 为 null。非分页集合直接放在 data 中。页码列表另加同级 `pagination: { page, pageSize, total }`。页码从 1 开始，每页默认 20、最大 100，超出末页仍返回总数。预览续读游标由业务层维护。

失败返回 `{ error: { code, message, details? }, requestId }`，使用 4xx 或 5xx。无法解析用 400，参数校验失败用 422，冲突用 409。客户端按状态和大写下划线字符串码处理。通用码在 `@mothership/api/contracts` 声明，业务码在所属模块声明并通过公开入口接入 `api-inventory.test.ts`。仅公开已投影的诊断信息。每次请求独立生成 requestId，并写入 `X-Request-Id`。业务操作的 requestId 保留在 data 内。

功能路由返回业务值或带状态的响应，由 `createApp` 和工作台网关经 `@mothership/api/server` 统一输出。禁止在业务路由重复包装或自行生成追踪 ID。控制台通过 `BrowserApi` 读取普通数据和分页，原始通道用于文件或协议响应。multipart 上传的 JSON 回执仍要解包。

Better Auth、原生知识库跳转和鉴权、模型推理、MCP、SSE、WebSocket、DSH 原生代理、探针、OpenAPI 和发行引导遵循各自协议。文件成功时直接传字节，传输前的业务失败走统一错误。

<a id="business-errors"></a>

### 业务错误码与公开参数

先查 [公共码](../../packages/api/contracts.ts) 和[业务码清单](../../app/server/__tests__/error-catalog.ts)。按[错误路径与验证清单](error-coverage.md)沿着入口、服务、异常处理、存储、读取和界面核对字段。只改展示或历史记录时也要检查。错误码标识原因，权限、是否可重试、操作是否已完成由状态和业务规则判定。

**语言与诊断边界**。服务端按稳定码和白名单参数表达原因，为兼容旧客户端，保留既有接口和历史记录中可安全公开的 `message` 原文。新诊断使用安全英文。禁止服务端按请求语言、进程区域设置或用户偏好选择错误文案。面向用户的控制台、工作台和本地启动器在客户端按码翻译。拒绝请求时区分来源无效 `INVALID_ORIGIN` 与权限不足 `PERMISSION_DENIED`，两者均保持 403。

**启动和运维命令**。配置校验在 [configurationDiagnostics](../../app/server/operator-errors.ts) 登记具体原因，如 `throw new ConfigurationError("CONFIG_S3_BUCKET_INVALID")`。动态字段仅允许代码中确定的配置项名称。错误码改造须保留原有失败原因、可安全公开的定位信息和恢复建议。已知业务冲突保留原码，不能用通用阶段诊断覆盖。数据库通用异常码须结合受控的操作上下文识别具体原因，不能根据异常文案推断。启动、迁移、部署、初始化、SDK 打包和启动器发布命令在标准错误输出 `[稳定码] 安全英文诊断`，保留非零退出状态和机器可读标准输出。独立命令在各自发布单元维护码表。外部异常只按可信错误码、阶段和状态归类，禁止回显参数值、凭据、SQL、堆栈或原始异常。在不同语言环境下触发同一失败，确认错误码、英文诊断和退出状态一致，并检查输出中没有敏感信息。

1. 普通权限拒绝可复用 `PERMISSION_DENIED`，保留 403、归属检查和拒绝时的信息边界。同一原因的不同限制值用参数。需要不同建议时在所属包分别声明稳定码，例如同为 409 的 `INVITATION_ALREADY_ACCEPTED`、`INVITATION_REVOKED`、`INVITATION_EXPIRED`。保留已发布码的含义和历史翻译。
2. 新码使用大写的“业务对象_失败原因”。包根公开导出码表，在 `businessReasons` 登记，包括只出现在成功响应中的失败码。规范化后必须匹配 `^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$`。同一原因跨场景共用声明。已有多义码需要细分时可用受限的 `params.reason`，如 `NO_ELIGIBLE_NODE` 的 `NODE_STORAGE`，原码继续控制分配建议。
3. 业务层只构造可公开描述和必要参数。在[公开参数表](../../packages/api/error-params.ts)登记字段或子原因枚举，新字段同步更新 OpenAPI。路由交给统一包装器的内部值为 `{ error, code, params? }`。包装器提取允许的值写入 `error.details.params`。未知码、非法值和缺失参数不能放宽校验。保留既有安全诊断字段和 500 脱敏。不得把异常对象、凭据、请求体、内部路径、上游正文或任意翻译选项写入公开诊断。
4. 以 Skill 数量上限为例，[检查服务](../../packages/skills/src/services/packages.ts)抛出 `new SkillLimitError("SKILL_BATCH_LIMIT", { limit: skillLimits.packages })`。由[路由](../../packages/skills/src/routes/packages.ts)保留 413 和参数，统一生成下列响应。客户端从 `ApiError.details` 读限制，不从文案提取数字。

```json
{
  "error": {
    "code": "SKILL_BATCH_LIMIT",
    "message": "一次最多上传 50 个 Skill",
    "details": { "params": { "limit": 50 } }
  },
  "requestId": "6180ab4f-0844-436d-936b-305ce1391251"
}
```

5. HTTP 成功但个别项失败时，保留成功状态、原文本和重试字段，在失败项补充可选码及 `details.params`。成功数据不会经过 HTTP 错误过滤器，所属包须在写入和读取时分别投影。记录同时写入或清除原因和码，保留当时的限制值，旧记录缺码时只展示安全原文或根据可靠状态展示摘要。
6. [界面规范](ui-guidelines.md#failure-display)要求中英文同步。运行 `bun run check:api`、`bun run check:i18n`、受影响模块测试及跨包集成测试。[关联检查](../../app/server/__tests__/error-catalog.test.ts)校验两套模板和参数，[接口清单](../../app/server/__tests__/api-inventory.test.ts)检查归属和路由。新增分支须另测真实返回的码、参数、追踪编号和拒绝场景。码表检查无法发现完全未登记的异常分支，评审时仍须核对所有出口。

**独立调用方。** 设备与工作台自有 JSON 继续走版本化接口。第三方协议保留原生状态、ID、关闭码、流及错误体，按来源分别判断，严禁把上游 401 当作控制台会话失效。详见 [DSH](../../packages/dsh-integration/README.md#失败提示与兼容性)、[启动器](../../packages/local-workbench-launcher/README.md)和 [Cluster](../../packages/opensandbox-cluster/UPSTREAM.md)。各自的码表和语言资源随组件发布。

### 接口变更验收

1. **核对路由和状态码。** 在 [路由分类](../../packages/api/routes.ts) 中核对路径、分页、文件和创建状态。新增协议例外须限定到必要的路径，注明协议原因，并测试普通业务接口仍走统一契约。控制层接口还须核对 `/openapi/json` 与实际响应是否一致。
2. **核对接口清单。** [接口清单测试](../../app/server/__tests__/api-inventory.test.ts) 会遍历已装配插件的路由。新增提供 HTTP 接口的功能包时，须在测试中装配其插件。独立网关和设备 WebSocket 握手入口须显式列出方法和路径。运行 `MOTHERSHIP_API_INVENTORY=1 bun run check:api` 可查看调用方、协议和例外原因。
3. **验证实际调用。** 同步修改受影响的客户端和代理配置。测试普通 JSON 接口的成功和失败响应，核对状态码、包装体、字符串错误码，以及响应体的 `requestId` 与响应头 `X-Request-Id` 是否一致。涉及授权时覆盖拒绝访问。修改网关或设备通道时还须验证对应的工作台和启动器流程。
4. **提交前运行检查。** 运行 `bun run check:api` 或包含它的 `bun run typecheck`，再运行受影响的业务测试。跨包变更验证端到端行为。PR 中说明检查结果、受影响的调用方及兼容性影响，破坏性变更同步更新升级和回退说明。

前端构建后可执行 `bun app/web/src/__tests__/knowledge-documents.browser.mjs` 验证模拟接口下的分页和上传重试。

## 创建或修改模块

先在目录架构中确认能力归属；复用已有功能包，不为未来版本预建框架。新增包使用 TypeScript strict 和 ESM，在 `app` 显式装配，完成后同步更新架构、开发和运维文档中受影响的部分。外部输入在 HTTP、配置或外部服务边界校验。

<a id="internal-http"></a>
### 内网 HTTP 策略

在应用装配时用 [internal-http.ts](../../app/server/internal-http.ts) 校验运营方配置的浏览器入口和沙盒回连地址。新集成使用同一个 `internalHttpPolicy` 实例的 `origin`，传入配置键和原始值，保留校验后的具体 origin。动态工作台单独验证一级子域模板。服务间私有连接由相应适配器校验。

HTTP 通配规则只在读取配置时匹配。不要用它匹配请求的 Host、Origin、跳转参数或 OIDC 回调，也不要下发规则。前端业务操作 ID 用 `@mothership/api/client` 的 `newRequestId()`，普通内网 HTTP 下浏览器可能不提供 `crypto.randomUUID()`。新增入口须覆盖 HTTPS、缺少许可、端口和子域边界、非法地址以及业务拒绝路径。见[部署示例](../operations/deployment.md#internal-http)。

### 控制台内置业务与企业定制

先判断交付边界。跨部署共享的主线业务在功能包中实现。单个企业维护的功能先查[公开扩展点](../arch/console-extensions.md)，按[独立插件开发指南](console-plugin-development.md)交付。原生 DSH 插件由成员从工作台投稿，可信的已构建包也可由平台管理员在[插件中心直接发布](../arch/system-resources.md#控制台直接发布-dsh-插件)。

- 内置业务在 [business-plugins.ts](../../app/server/business-plugins.ts) 中调用 `host.install(name, requires, create, configure)`。按构造顺序列出必需依赖，create 同步返回业务接口，configure 中用 life.mount、life.every、life.close 登记路由、任务和清理。不要在 main.ts 追加业务计时器。异步初始化前先登记清理。新增路由同步更新 API 清单测试。
- 反向权限和引用检查用请求时回调，调用者已开启发布事务时传递同一连接。必需处理器缺失时拒绝操作，不能把未知影响当成无影响。
- 页面从功能包的 web 入口导出。在 [business-pages.tsx](../../app/web/src/business-pages.tsx) 登记渲染，在 [business-navigation.ts](../../app/web/src/business-navigation.ts) 登记路径、描述、图标、分组和入口权限。控制台壳负责身份、范围、深链、切换保护及缓存。企业包用目录和统一动态路由，不逐包写页面分支。新增内置业务要同步内置清单的中文说明和部署条件。修改 SDK 导航时验证缺省分组、显式 null、跨包同名分组、旧地址与可见权限。版本化资源由资源包按类型校验归属，单独提供业务页面的插件自行处理数据与授权。
- 需要新扩展点时，先写一个最小消费样例和拒绝用例。更新主仓扩展声明和类型，在业务所属包增加受控接口，然后在宿主接入。同步更新版本、专题、指南、示例与 Skill。破坏性调整提升 SDK 主版本，列出需迁移的字段、接口和旧包停用表现。
- 设置专用的 `MOTHERSHIP_TEST_DATABASE_URL` 后运行以下用例。另跑 `bun run typecheck`、`bun run --cwd app build:web` 和受影响的浏览器检查。

```sh
bun test packages/console-sdk app/server/__tests__/business-plugins.test.ts app/server/__tests__/console-extensions.test.ts
bun test app/server/__tests__/enterprise-directory.test.ts app/server/__tests__/extension-resources.test.ts
bun test app/server/__tests__/console-uninstall.test.ts app/server/__tests__/extension-restart.test.ts
bun test app/web packages/console-extensions/web packages/extension-resources/web
bun run --cwd app build:web
bun app/web/src/__tests__/extension-navigation.browser.mjs
```

## 组装和依赖规则

前端业务请求使用应用壳注入的 `BrowserApi`，JSON 调用 `api()`，multipart、图片、文件和下载调用 `api.raw()`，统一保留账号上下文和错误码。控制台扩展代码入口由宿主按已授权目录和摘要同源加载，入口中不得嵌入业务数据或秘密。其他受保护资源不直接使用裸 `fetch`、图片 `src` 或下载 `href`。先经绑定传输获取内容，再以 Blob URL 展示或下载，使用完及时释放。

1. **功能包创建内部实现，`app` 显式挂载。** 只有 HTTP 入口的功能包导出 Elysia 插件工厂。需要对其他包提供业务能力时，导出返回 `plugin` 和窄业务接口的工厂。`app/server` 注入数据库、认证等共享依赖，显式连接跨包接口，再通过 `.use()` 挂载插件。跨包依赖走普通参数，无需从 Elysia 上下文查找业务服务，内置业务不需要企业包清单。比如打开工作台，`identity` 核验身份，`sandboxes` 确认归属和就绪，`app/server/workbench` 负责浏览器接入和连接撤销。
2. **一个功能包可同时拥有服务、数据和专属页面。** 从 `src/index.ts` 装配并公开服务与路由；同一包中的实现按下文分层。需要表时加 `db/schema.ts`，需要管理页面时加 `web/index.tsx`。测试文件及测试专用夹具、辅助代码统一放在对应模块的 `__tests__/` 目录，不与业务 TS 文件混放，也不使用 `tests/` 等其他测试目录名；跨包行为在 `app/server/__tests__/` 做集成验证。`app/web` 负责路由、壳和通用组件，直接挂载各包页面。组织页和成员页由同一个 `identity` 包维护。
3. **通过公开入口跨包调用，保持无环。** 例如，`agents` 向资源包查询版本和权限；资源包不会反向依赖 `agents`。需要展示「哪些 Agent 引用了这项资源」时，由应用装配 Agent 的查询和资源页面。浏览器只导入 `@mothership/<name>/web` 或明确可在浏览器使用的入口。外部适配优先放在消费它的包；实际需要替换时才提炼接口。
4. **一张表只有一个 owner。** 功能包维护自己的业务表，`app` 汇总 Drizzle schema 并统一管理迁移。跨包业务读取走公开服务。每个数据访问和外部资源调用都要在服务端核验当前组织和权限。
5. **平台和 DSH 分开运行。** 控制层使用 Bun；沙盒内使用上游 DSH 自身的运行时。DSH 侧配置和插件与控制层通过清单或服务 API 交互，不导入控制层内部代码。成员可接入个人第三方资源；用企业模型或 MCP 仍须经过平台鉴权，企业上游密钥不进成员沙盒。

<a id="independent-services"></a>

## 独立基础服务边界

OpenSandbox Cluster 是可独立使用的基础服务，不能依赖 Mothership 的业务模型或目录约定。

- **Cluster 拥有通用基础能力**：资源池、节点、实例调度、容量、租期，以及通用挂载路径解析、HTTP / WebSocket 传输。调用方提供的路径、元数据与应用请求头按通用协议校验和传递，Cluster 不解释其业务含义。
- **业务适配归消费方**：成员和组织归属、工作台 ID 与目录布局、`/data` 挂载、数据保留和清理任务、业务幂等状态、工作台与工具沙盒的用途标签约束、内置池的容量及租期默认值、不可删除保护等由 `sandboxes` 维护。DSH 镜像和运行时适配继续归 `dsh-integration`，由控制层装配。
- **禁止向 Cluster 写入业务约定**：不得新增工作台或成员业务表、专用清理接口，或硬编码 `workspaces/<id>`、DSH 镜像、Mothership 专属请求头和内置资源规则。也不得让 Cluster 导入控制层功能包或读取其业务数据库。
- **扩展前检查可复用性**：确需增强 Cluster 时，接口和持久状态必须能独立描述为通用基础能力，并由 Cluster 自己的测试证明；业务参数及流程留在消费方适配器中。评审时同时检查接口、schema、后台任务、默认配置与测试夹具，不能只检查包的导入依赖。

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

<a id="authorization"></a>

### 角色与授权

新增模块、接口或运行时入口时，按[成员与授权](../arch/authorization.md)检查以下规则。

1. **登记动作。** 优先复用语义一致的权限点。新增动作在 [permissions.ts](../../packages/authorization/src/permissions.ts) 登记允许的数据范围和 ACL 要求。角色及权限映射只在 [roles.yaml](../../packages/authorization/config/roles.yaml) 维护，随部署同步。检查 `*` 和模块通配符是否会让已有角色自动获得新动作。
2. **服务端鉴权。** 从会话或工作台绑定解析主体。组织操作调用 `requireOrg` 并传入具体动作，其他操作通过 `@mothership/authorization` 的 `can`、`canMany` 等接口判定。本人操作从服务端查询归属。禁止用 `platformAdmin` 或角色键代替权限检查。角色绑定、初始化和最后管理员保护仍可识别特定角色。
3. **资源使用。** 管理权与使用权分开检查。工作台使用资源时，除对应的 `*.use` 权限外，还须通过资源包的可见性查询核验 ACL、版本状态和固定依赖。实现查询时通过 `@mothership/authorization/acl` 的 `grantedTo` 在分页、计数前筛选。列表、详情、下载和运行时遵循同一规则。敏感写入在事务内复核，保持授权修订和审计一致。
4. **控制台适配。** 使用服务端返回的能力和可分配角色，避免为不可见功能发起查询。切换账号或组织时刷新能力，禁止在前端另维护角色权限映射。

模块测试放在包内 `__tests__/`，跨包测试使用专用 PostgreSQL 和 `MOTHERSHIP_TEST_DATABASE_URL`。至少覆盖拒绝、跨组织、同一账号切换角色、独立撤权和旧修订请求。

<a id="resource-ids"></a>

## 数据库与接口：资源统一用 ID

- **表主键**：每张资源表使用独立、稳定、不可变的 `id` 作为单列主键。名称、邮箱、slug 和网关模型名等业务字段按需加唯一约束，例如 `(organization_id, slug)`，不作主键。成员关系、发布版本等如果可独立引用或管理，也要有自己的 `id`；仅用于连接的内部关联表可以用复合主键。
- **接口标识**：资源响应统一返回 `id`，读取、更新、下架与删除通过该 ID 定位，例如 `GET /api/skills/:id`。关联字段使用 `organizationId`、`skillId` 等有业务含义的名称；名称和 slug 可以用于查找。服务端拿到 ID 后仍要检查当前组织、资源归属与操作权限。
- **外部 ID**：Mothership 持有自己的资源 ID。Cluster 沙盒 ID、供应商模型 ID 等单独存储，由适配层映射；已有第三方表和接口沿用其约定，不因这条规则改造上游源码。

### 企业插件的跨包验收

在仓库根目录设置专用的 `MOTHERSHIP_TEST_DATABASE_URL`，该账号需要 `CREATEDB`。以下测试通过真实 PostgreSQL、私有 RustFS 和插件服务接口，从投稿走到发布、授权、下载和撤权。打开恢复选项会将同一停写窗口的数据库转储和整个对象卷还原到另一数据库及卷，以恢复后的发布引用重新下载并比对 SHA-256。测试需要 Docker。

```sh
MOTHERSHIP_TEST_RUSTFS_BOOTSTRAP=1 MOTHERSHIP_TEST_PLUGIN_RESTORE=1 \
  bun test app/server/__tests__/plugin-lifecycle.test.ts
```

应用导出另有一组跨包验证。沿用上述专用测试数据库及 Docker 环境，以下命令验证工作台与成员隔离、HTTP 契约、并发复用、真实 RustFS、工作台关机后的重复下载和撤销。独立部署与模拟模型探针见 [DSH 集成测试](../../packages/dsh-integration/README.md#从工作台导出应用)。

```sh
MOTHERSHIP_TEST_RUSTFS_BOOTSTRAP=1 bun test app/server/__tests__/app-export-http.test.ts app/server/__tests__/app-export-jobs.test.ts app/server/__tests__/app-export-delivery.test.ts app/server/workbench/__tests__/export-access.test.ts
```

工作台在确认前调用 Host 的 `prepare`，然后向 `POST /api/v1/workbench/app-exports` 提交 `previewId`、`input`、`confirmedEnterprise`。重复提交同一预览复用原操作。浏览器只获得任务信息。Host 以实例凭证向 `POST /api/v1/runtime/app-exports/claims` 提交 `previewId`。未确认时返回 `waiting`，已领取且开始上传、已取消或命中缓存时返回 `closed`，可领取时返回 `claimed`、任务 `id` 和仅供当前实例上传的 `handoff`。重试仅依据历史记录中的 `description`、`pluginNames` 等恢复表单，必须重新预览和鉴权。

导出错误由控制台和工作台分别按当前语言渲染。下表列出新增业务码及允许公开的参数。历史失败保留原始追踪编号，禁止在失败详情中附带工作台路径、任务凭证或对象地址。

| 错误码 | 公开参数 | 恢复方式 |
| --- | --- | --- |
| `APP_EXPORT_SOURCE_CHANGED` | 无 | 重新预览和确认 |
| `APP_EXPORT_BUNDLE_LIMIT` | `limit` | 减少插件数量 |
| `APP_EXPORT_SIZE_LIMIT` | `maxBytes` | 缩减交付内容 |
| `APP_EXPORT_QUOTA_EXCEEDED` | `maxBytes` | 复用已有包或等待过期 |
| `APP_EXPORT_INTEGRITY_FAILED` | 无 | 核对插件与模板后重新生成 |
| `APP_EXPORT_EXPIRED` | 无 | 重新导出 |
| `APP_EXPORT_INTERRUPTED` | 无 | 恢复工作台后重新导出 |

在 Docker Desktop 开发机可运行 `bun app/server/workbench/__tests__/plugin-center.preview.ts`。预览使用同一测试数据库环境变量，创建新库、私有对象存储、独立的原生 DSH 容器和生产工作台网关。测试用 Cluster 转发器将 HTTP/WebSocket 发往对应容器。启动后从终端给出的地址登录控制台，从仅当前用户可读的临时文件取得测试账号。成员从「我的工作台」进入 DSH，管理员在「插件中心」处理投稿。Ctrl+C 结束并清理本次资源。
