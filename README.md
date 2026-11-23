# Mothership

基于 DeepSeek Harness 的企业 Agent 控制层。管理员邀请成员、分配沙盒、发布企业模型、Skill、MCP 和定制 Agent。成员登录后进入自己的原生 DSH Web，也可以自行接入个人资源。

控制层的登录、邀请、后台和成员入口统一采用深绿、暖白主题，适配桌面和手机。主题、品牌和页面组件由 `@mothership/ui` 维护，新增页面遵循[界面规范](docs/ui-guidelines.md)。邀请制账号使用邮箱与密码登录。

[功能设计](docs/design/v1.md) · [页面线框](docs/design/wireframes.html) · [目录架构](docs/architecture.md) · [开发问题、决策和验收记录](docs/development-decisions.md)

## 本地启动

1. 运行 `bun install --frozen-lockfile`。准备专用 PostgreSQL 数据库，复制 [.env.example](.env.example) 为 `.env` 并填写 `DATABASE_URL`、随机的 `BETTER_AUTH_SECRET` 和 `MOTHERSHIP_URL=http://localhost:5173`。
2. 运行 `bun run db:migrate`。通过环境变量 `ADMIN_EMAIL`、`ADMIN_PASSWORD` 提供首位管理员账号，再运行 `bun run admin:bootstrap`。后续账号从后台发邀请，由管理员复制链接分享。
3. 运行 `bun run dev`（API 默认监听 `127.0.0.1:3000`）；另一个终端运行 `bun run --cwd app dev:web`，打开 [管理后台](http://localhost:5173)。不配置沙盒时仍可管理组织、成员和资源。
4. 要接 DSH，使用下文的独立 Cluster、默认镜像和工作台域名配置。纯本机测试可设 `WORKBENCH_DOMAIN=localhost`、`WORKBENCH_HTTP=true`、`WORKBENCH_PUBLIC_PORT=3001`，并让浏览器通过 `<workspace-id>.localhost:3001` 访问。

## 工作台部署

- 构建和导入 [DSH 镜像](packages/dsh-integration/README.md)。独立部署 [OpenSandbox Cluster](packages/opensandbox-cluster/UPSTREAM.md)，创建资源模式池，注册可用的节点。填写 `CLUSTER_URL`、`CLUSTER_KEY`、`CLUSTER_POOL` 和 `DSH_IMAGE`。生产按镜像仓库 digest 配置，保证各节点镜像一致。
- `bun run --cwd app build:web` 生成 `app/web/dist`。反向代理在控制台域名服务静态文件，前端路由回退到 `index.html`，同源 `/api/` 转发给控制层 API。代理应覆盖客户端传入的转发 IP 头。工作台域名配置通配 DNS/TLS，例如 `*.workbench.example.com`，转发到工作台端口，保留原始 `Host`，开启 WebSocket Upgrade，关闭响应缓冲。控制台和成员工作台分别使用独立域名；内部 Cluster 和沙盒端口不向公网发布。
- `MOTHERSHIP_RESOURCE_ORIGIN` 是沙盒可访问的控制层 API origin。沙盒用自己的短期凭据请求清单、模型和 MCP，不能取得平台上游服务凭据。开发期间只有在隔离网络里才启用 `MOTHERSHIP_INTERNAL_HTTP=true`。
- 注册 LiteLLM OpenAI 兼容入口和受限服务凭据，配置允许的模型别名；平台管理员在「模型网关」页面给组织分配。MCP 连接在部署配置中登记固定的 Streamable HTTP 地址、允许的组织 ID 和凭据环境变量，由组织管理员探测并发布给成员。
- 新版沙盒每 5 秒检查企业模型、Skill、MCP 和 Agent 的更新。管理员可在「成员沙盒 → 诊断」看同步状态，成员可刷新 DSH 页面读取最新预设。正常发布不用重启；「重启 DSH 并同步配置」仅用于故障恢复。
- 管理员可在模型、Skill、MCP 或 Agent 的版本详情里将指定版本下架或恢复上架。恢复保留原版本 ID 和配置，沿用当前发布范围及授权。引用该版本的 Agent 在所有依赖有效时重新可用；恢复历史版本不会将它设为默认版本。
- 只有确认池中所有可调度节点能回挂同一份持久存储，才设 `SANDBOX_VERIFIED_PERSISTENCE=true`。为每个工作台提供节点侧 `<workspace_root>/mothership/<workspace-id>`，让沙盒用户 UID/GID 1000 可写；该目录挂载在 `/data`。单节点的本机路径可以试点，多节点需共享存储。该开关关闭时，租期到期会丢失容器内数据。

## 验证

```sh
bun run typecheck
bun run check:ui
bun run --cwd app build:web
DATABASE_URL=<test-postgres-url> bun run db:migrate
MOTHERSHIP_TEST_DATABASE_URL=<test-postgres-url> bun test app
```

用空白测试库运行数据库用例；用例会写入测试账号、组织和资源。Cluster 自己的依赖和检查独立执行，见 [上游维护说明](packages/opensandbox-cluster/UPSTREAM.md)。
