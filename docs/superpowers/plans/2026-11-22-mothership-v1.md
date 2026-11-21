# Mothership V1 实现计划

> 按下列任务顺序验证和本地提交，每个提交只交付一项可独立审阅的改动。

**目标：** 管理员邀请成员、分配 DSH 工作台并发布企业资源；成员直接使用自己的原生 DSH Web。

**架构：** 功能包工厂创建内部服务，`app` 注入共享依赖，显式连接公开业务接口并用 Elysia `.use()` 挂载。OpenSandbox Cluster 单独运行；DSH 用官方 profile 和插件。

**技术栈：** Bun、TypeScript、Elysia/OpenAPI、PostgreSQL/Drizzle、Better Auth、React/Vite、TanStack Router/Query、Ant Design。

**规格：** [功能规格](../../design/v1.md) · [页面评审稿](../../design/wireframes.html) · [目录架构](../../architecture.md)

## 全局约束

- 资源主键和 API 标识均为 `id`；Cluster、模型供应商等外部 ID 单独保存。
- 组织和成员的角色、状态和资源归属从服务端取得；浏览器输入不能表明授权。
- 企业 MCP 由平台托管，首期只允许远程 Streamable HTTP。成员可以在原生 DSH 自接个人资源；企业上游服务凭据不进入沙盒。
- 独立 Cluster 和原生 DSH 不与 Elysia 控制层共进程。不开自助注册，不接企业 SSO。
- 有风险的产品行为先写失败测试，修复后运行受影响的检查及必要集成测试再提交。

## 审查重点

1. 其他组织或其他成员的工作台与资源 ID 不能用于读取、调用或升级为 WebSocket。
2. 沙盒并发启动只预留一个实例；请求结果不确定时先查原实例，再决定是否重试；停止后不能静默换空卷。
3. 邀请仅能用于指定邮箱且到期或撤回即失效；阻止公开注册及组织管理员越权。
4. 开着的工作台连接和企业调用在权限失效后要阻断；浏览器、日志和 DSH 配置无上游密钥。
5. Agent 引用已发布版本，分享不授予依赖权限；下架资源立即拒绝后续模型/MCP 请求。

## 任务与提交顺序

- [x] **基线**：保留 Cluster 原样导入验证记录，控制层骨架另提交。两者均与功能提交分开。
- [x] **应用宿主**（`app/server/app.ts`、`app/server/main.ts`、根工具链）：实现 `createApp()`，提供 `GET /health` 和 OpenAPI JSON。验证返回 200、文档包含健康端点；锁文件可复用、类型检查通过。
- [x] **Cluster WebSocket**（`packages/opensandbox-cluster/src`）：为绑定沙盒端口新增服务端 WS 代理，复用节点、绑定、租期、路径校验；用真实本地 WebSocket 验证二进制/文本、关闭及拒绝。保留现有 HTTP 行为，记录 direct 和 FRP 部署检查结果。
- [x] **身份、组织与邀请**（`packages/identity`、`app/server/db`）：初始化 PostgreSQL 并迁移；Better Auth 提供账号和会话。控制层提供受邀注册、组织与成员 API、停用和最后管理员保护。用独立测试库验证双组织、邀请重放和拒绝自助注册。
- [x] **沙盒管理**（`packages/sandboxes`）：组织管理员分配/预启动/停止，成员按归属启动和查询进度；Cluster 客户端适配 v2 管理 API，存放资源 ID 与远端 ID；验证并发与失败恢复。仅在验证持久卷后开放释放计算并保留会话。
- [x] **原生工作台接入**（`app/server/workbench`、`packages/dsh-integration`）：登录后发一次性交接，独立工作台域以会话代理 HTTP/WS，隔离管理 Cookie 与服务凭据；用同一镜像验证原生 UI、重连和撤权。Docker 单节点通过直连和同目录挂载重建；生产节点与 FRP 验收另行记录。
- [x] **后台壳及组织/成员/沙盒页**（`app/web`、相应包的 `web`）：按评审线框使用 React 和 Ant Design；验证管理员进入后台、成员直接进入或看到状态页。
- [x] **企业模型**（`packages/models`）：目录与版本、受众、LiteLLM 调用授权、管理页与官方模型插件配置；用本地模拟上游验证流式返回、撤权和上游凭据未暴露。
- [x] **Skill**（`packages/skills`）：上传可审阅文本包、发布、下架和受众；持久保存制品并生成 DSH 官方 filesystem 插件配置；验证路径安全与版本保留。
- [x] **企业 MCP**（`packages/mcp`）：测试工具列表、托管上游连接和凭据、版本发布与撤权、管理页；用模拟 Streamable HTTP 服务验证身份转换、调用授权和连接收尾。
- [x] **定制 Agent**（`packages/agents`）：发布不可变版本、校验依赖权限交集、管理页、DSH preset；验证多个受众和旧版本行为。
- [ ] **部署与试点验收**：用隔离的测试部署验证双组织、管理员发布到指定成员、原生 DSH 使用四类资源，以及资源和成员撤权。单项验证通过；真实企业网关、FRP 和跨节点持久化留给试点。详见 [验收记录](../../development-decisions.md)。
