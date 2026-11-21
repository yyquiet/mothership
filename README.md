# Mothership

基于 DeepSeek Harness 的企业 Agent 控制层。管理员管理组织、成员和企业资源；成员登录后进入自己的 DSH 沙盒，在原生 DSH Web 中工作。

这是初始 Bun workspace，已建立应用和功能包的目录，业务尚未实现。

- [目录架构与功能包归属](docs/architecture.md)
- [OpenSandbox Cluster 本地源码与上游版本](packages/opensandbox-cluster/UPSTREAM.md)
- [项目协作说明](CLAUDE.md)

`bun install --frozen-lockfile` 安装工作区依赖；`bun run dev` 启动控制层 HTTP 服务，默认监听 `127.0.0.1:3000`。配置见 `.env.example`。在启动前运行 `bun run db:migrate`，再用环境变量 `ADMIN_EMAIL`、`ADMIN_PASSWORD` 运行 `bun run admin:bootstrap`。认证只允许邀请开户。当前可访问 `/health` 和 `/openapi/json`。运行 `bun test app` 与 `bun run typecheck` 验证控制层；Cluster 在自己的目录单独验证。
