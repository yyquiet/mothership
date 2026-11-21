# OpenSandbox Cluster 上游与本地维护

- 上游：[yyquiet/opensandbox-cluster](https://github.com/yyquiet/opensandbox-cluster)
- 导入基线：[`775986f8c612854fdb3647b5813a2cf4b866689f`](https://github.com/yyquiet/opensandbox-cluster/commit/775986f8c612854fdb3647b5813a2cf4b866689f)（`main`，版本 `0.1.0`）
- 许可证：[Apache-2.0](LICENSE)

这是存放在 Mothership 仓库内的本地源码副本，供后续修改。导入保留了上游版本文件、锁文件、迁移、Dockerfile 和测试；没有嵌套 Git 仓库。上游 GitHub 工作流保留为参考，位于子目录，不会在 Mothership 根仓库自动运行。

Cluster 是独立进程，使用自己的 Bun 锁文件和 SQLite。从此目录运行 `bun install --frozen-lockfile` 和 `bun run precheck`，需使用上游 `package.json` 要求的 Bun 版本（当前为 1.4.3 或更高）。本目录是 Cluster 镜像的构建上下文。Mothership 通过服务 API 与 Cluster 通信，根 workspace 不安装 Cluster 的依赖。

升级时，以记录的基线比较上游改动，合入后保留 Mothership 补丁，并更新本文的基线和差异。不要把本地运行数据、凭据或依赖目录一并导入。

本地增加资源模式 WebSocket 入口：`GET /api/v1/sandboxes/:sandboxId/ws/:port/*`。它要求 Cluster 服务 Bearer 凭据，从绑定查找真实沙盒 ID；租期到期或绑定失效后关闭连接。Mothership 负责浏览器和成员授权。已验证本地回显节点及 OpenSandbox Server v0.3.0 direct 节点的真实 DSH 会话 WebSocket；FRP 部署仍需独立端到端验证。
