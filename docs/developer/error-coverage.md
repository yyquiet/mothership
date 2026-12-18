# 错误路径与验证清单

新增失败分支时，先读[业务错误码与公开参数](development.md#business-errors)和[界面规范](ui-guidelines.md#failure-display)。下表按产生原因的模块查找测试。各行列出代表性分支，完整路由以运行时登记为准，码表以[各包公开导出](../../app/server/__tests__/error-catalog.ts)为准。测试文件名相对于所属模块的 `__tests__/` 或应用的 `app/server/__tests__/`、`app/web/src/__tests__/`。

## 从接口查到使用者

在仓库根执行 `MOTHERSHIP_API_INVENTORY=1 bun run check:api`，按输出的来源、方法、路径、调用方和协议查找路由。普通 JSON 和分页失败通过 [API 包装器](../../packages/api/server.ts)返回。只投影[允许的参数](../../packages/api/error-params.ts)。`requestId` 对应本次 HTTP 尝试。成功响应内的失败、后台记录、原生消息和客户端本地错误需要另查。没有 HTTP 回执时不得用任务、操作、安装或设备编号冒充请求编号。

| 归属与入口 | 检查的原因与字段 | 保存、展示与恢复 | 回归入口 |
| --- | --- | --- | --- |
| identity、authorization 的登录、邀请、成员、目录和权限 | 账号上限、邀请状态、目录关系数或快照大小、权限拒绝 | 原生认证 500 保留同源平台响应头中的请求编号。预览、提交及撤销分别核验身份。拒绝时隐藏受保护对象 | identity 的 business-errors.test.ts、identity-errors.browser.mjs、auth-errors.test.ts、permissions.browser.mjs |
| skills 的检查、导入、覆盖、读取 | 包数量、文件数和字节上限，逐项失败及过期预览 | 保存预览和单项回执。重检后只用当前预览的标识。成功下载保持原字节 | skills.test.ts、batch-errors.browser.mjs |
| plugins、agents、publications 的检查、审核和发布 | 路径与诊断、固定依赖失效、版本变化、清理失败 | 保留审核意见、受控诊断、每项状态与重检要求。服务端复核依赖和授权 | plugin-review.test.ts、plugin-lifecycle.test.ts、agent-publication.browser.mjs |
| models 的连接测试、激活、同步、预算与调用 | 供应商状态、检查阶段、同步故障、额度拒绝 | 测试记录按项读取。上游 401 不触发平台登出。不得因切换语言重放推理或连接测试 | failures.test.ts、runtime-errors.test.ts、dsh-gateway-errors.test.mjs |
| mcp 的配置、测试和调用 | 字段与配置上限、分页、工具数、上游状态 | 测试阶段和回执分开。原生 JSON-RPC、流和工具调用保持各自的终止语义 | reports.test.ts、test-receipts.test.ts、streamable-http.test.ts |
| knowledge 的库、文档与原生入口 | 维护、关联变化、结果未知、大小限制和处理失败 | 删除结果未确认时只读核实。单件 404 由限定库和文档 ID 的批量读取复核，批量命中只确认资料存在。复核失败或保留件无法通过单件读取时保持维护。待删件仍存在时，人工核实返回 `KNOWLEDGE_DELETE_CONFIRMATION_REQUIRED`。旧替换任务缺少删除记录时须先人工核实两份资料的删除任务。原生权限明确拒绝时返回 `KNOWLEDGE_DELETE_PERMISSION_DENIED`。保留原生鉴权、来源检查和跳转 | jobs.test.ts、unknown-writes.test.ts、weknora.test.ts、knowledge-documents.browser.mjs、dsh-knowledge.test.mjs |
| console-extensions、console-sdk、extension-resources 的安装、启停、清理、资源与操作 | 包、清单、代次、权限和卸载失败 | 安装记录用可空的 `failure` JSONB 保存结构化错误码与白名单参数（`location`、`group`、`page`、`entry`、`declared`/`current`），不存储中文文案。格式 2 的契约与配置位置仅通过 `details.params.location` 经白名单投影，Worker 契约不兼容统一返回 `EXTENSION_SDK_WORKER_INCOMPATIBLE`。打包诊断不打印声明或编译器原文。停用和重装检查旧代次。二进制、流和扩展自定义结果按声明消费 | console-extensions.test.ts、extension-restart.test.ts、extension-resources.test.ts、extension-navigation.browser.mjs |
| scheduler 的注册、计划、停止和执行记录 | 未注册、任务忙、并发上限、超时、取消与中断 | `scheduler_run.reason_code` 可空，仅按状态与错误码白名单校验，不存储中文文案。切换语言不重新调度 | scheduler.test.ts、executor.test.ts、i18n-business.browser.mjs、database-migrations.test.ts |
| sandboxes、workbenches 与工作台网关 | 节点、存储、工作区操作、设备离线、启动和更新失败 | 分开检查状态、错误码和重连条件。明确拒绝创建时区分原节点名额、资源、拉取镜像和启动失败。超时先查询原操作，服务凭据失败或设备换连不触发会话恢复。设备返回 DSH_STATE 时提示核对状态 | local-workbench.browser.mjs、cloud-dsh-update.browser.mjs、workbench-reconnect.browser.mjs、workspace-cleanup-live.test.ts |
| 服务器配置、授权同步、存储和集群初始化 | 配置缺失、权限声明错误、服务不可达 | 用不同语言环境检查退出状态、具体诊断码和固定英文建议。日志不得包含密钥、连接串或原始异常参数 | operator-errors.test.ts、各初始化程序的集成测试 |

## 独立协议和发行物

- [DSH 集成](../../packages/dsh-integration/README.md)检查宿主和插件之间的消息、模型拒绝、代理中断、语言同步与更新回退。运行包与插件各自打包。原生 DSH 使用上游 Locale 接口，第三方界面、模型生成内容和供应商自定义正文不纳入控制台翻译。用 business-errors.test.mjs、workbench-language.browser.mjs、local-workbench-native.test.ts 和 cloud-update.integration.test.ts 区分模拟响应、本机运行和云端容器。
- [本地启动器](../../packages/local-workbench-launcher/README.md)按发行版本分别验证引导脚本、配对、控制与数据通道、直连和自检。核对 bootstrap.test.mjs、control.test.mjs、direct.test.mjs 和实际目标平台，明确操作系统与架构。下载和引导保持原文件格式。
- [独立 Cluster](../../packages/opensandbox-cluster/UPSTREAM.md)单独运行包内 precheck 和 web/__tests__/errors.browser.mjs。核对状态、ETag、204、创建拒绝头及绑定对账，未收到明确拒绝时不能假定创建失败。节点代理及隧道按原生协议处理。独立语言资源和锁文件由 Cluster 维护。
- 健康探针、OpenAPI、原生授权和下载入口按[路由分类](../../packages/api/routes.ts)验证。文件及流分别覆盖传输前拒绝与传输中断，已开始的响应不能再套 JSON。内部日志和异常堆栈不充当用户文案。

## 诊断信息的保存期限

- 工作区清理任务在已有 JSON 中保留失败码。其他仅有文本列的工作区操作按工作区 ID 和修订号在当前进程保留最近 1024 条公开诊断。重启、修订变化或淘汰后，只能根据可验证的当前状态给出建议并保留安全原文。缓存不参与权限、调度和重试决策。
- 知识库创建发出时，当前账号页面保留操作编号和本次提交的输入。回执丢失、格式无效或结果未确认时，关闭后重新打开抽屉仍可按原请求核实。创建请求在写入原生库并保存回执之前持有操作锁，恢复同一编号时可以识别进程中断留下的未确认记录。发起新的创建请求前须先在 WeKnora 核实结果。整页刷新会丢失页面内存。
- 旧版邀请接口的通用拒绝可能对应多种账号状态。提示刷新核对，不能根据预览时的账号信息断定当前应登录还是退出。

## 验收记录

每个变更列出触发条件、实际状态与码、允许的参数、追踪编号来源、重试前后状态和中英文展示。检查旧响应、未知码、缺参、敏感字段、取消与混合成功。历史数据用隔离数据库验证升级和旧版写入，不按原文补码。分别记录本机、真实依赖、模拟响应、跳过及目标平台限制。路由清单与模板检查不能证明每种故障已实际触发。
