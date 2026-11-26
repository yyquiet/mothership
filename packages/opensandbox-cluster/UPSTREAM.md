# OpenSandbox Cluster 上游与本地维护

- 上游：[yyquiet/opensandbox-cluster](https://github.com/yyquiet/opensandbox-cluster)
- 导入基线：[`775986f8c612854fdb3647b5813a2cf4b866689f`](https://github.com/yyquiet/opensandbox-cluster/commit/775986f8c612854fdb3647b5813a2cf4b866689f)（`main`，版本 `0.1.0`）
- 许可证：[Apache-2.0](LICENSE)

这是存放在 Mothership 仓库内的本地源码副本，供后续修改。导入保留了上游版本文件、锁文件、迁移、Dockerfile 和测试；没有嵌套 Git 仓库。上游 GitHub 工作流保留为参考，位于子目录，不会在 Mothership 根仓库自动运行。

Cluster 是独立进程，使用自己的 Bun 锁文件和 SQLite。从此目录运行 `bun install --frozen-lockfile` 和 `bun run precheck`，需使用上游 `package.json` 要求的 Bun 版本（当前为 1.4.3 或更高）。本目录是 Cluster 镜像的构建上下文。Mothership 通过服务 API 与 Cluster 通信，根 workspace 不安装 Cluster 的依赖。

升级时，以记录的基线比较上游改动，合入后保留 Mothership 补丁，并更新本文的基线和差异。不要把本地运行数据、凭据或依赖目录一并导入。

本地增加资源模式 WebSocket 入口：`GET /api/v1/sandboxes/:sandboxId/ws/:port/*`。它要求 Cluster 服务 Bearer 凭据，从绑定查找真实沙盒 ID；租期到期或绑定失效后关闭连接。Mothership 负责浏览器和成员授权。已验证本地回显节点及 OpenSandbox Server v0.3.0 direct 节点的真实 DSH 会话 WebSocket；FRP 部署仍需独立端到端验证。

本地扩展的 `POST /api/v2/pools/:poolId/sandboxes` 同时支持数量池和资源池，可用 `server_id` 固定节点。数量池在事务内按 `max_sandboxes` 扣减名额，`resources` 仍传给原生执行端作为单实例限制。v2 创建的数量实例沿用受管 GET、DELETE、代理、WebSocket 和固定租期；旧 v1 数量绑定沿用原协议。原生明确拒绝创建才释放预留；断连、网关超时、未识别的 5xx 或无有效 ID 时保持 `uncertain`，仅在原生返回一个 ID、该项的 attempt metadata 匹配、分页 totalItems 为 1 且 hasNextPage 为 false 时绑定该实例。其余情况继续保留名额，等待对账，不重发 POST。

下列接口须使用 Cluster 服务 Bearer，不接受浏览器 Origin 或 Fetch Metadata 请求：

- `DELETE /api/v2/sandboxes/:sandboxId/released-history`，请求 `{ "pool_id": "…", "server_id": "…", "provider_id": "…" }`。只消费与凭据匹配的 `released` 受管历史，不联系原生节点。记录已不存在仍返回 204；仍在运行、非受管或不匹配则返回 409 并保留记录。
- `POST /api/v2/platform/default-pool`，请求 `{ "pool_id": "default" }`。创建或原地转换数量池，设置默认租期 2592000 秒、上限 94608000 秒、新节点默认容量 10；保留现有数量节点容量、已有节点与全部绑定。原生节点配置的最大 TTL 需允许所请求的租期。
- `DELETE /api/v2/servers/:serverId/workspaces/:workspaceId/data`，请求 `{ "image": "<部署者信任的 DSH 镜像>" }`。调用方必须先停止并确认销毁所有访问该工作台的实例，锁住并终结该 UUID，不得在删除后复用。维护镜像由服务端配置，不能采用成员自填镜像。Cluster 仅允许规范的小写 UUID，受信维护实例使用两个固定的 bind mount。运维独占且稳定的 `workspace_root` 以只读方式挂载，`workspace_root/mothership/<uuid>` 是唯一可写的数据挂载。调用者无法传入路径或其他挂载，没有业务环境变量。镜像须提供 Linux、Node.js、`/proc/self/mountinfo` 和清除目录内容所需权限；原生节点须启用 bind mount 和已鉴权的沙盒端口代理，路径来源无法验证时返回错误。

维护实例通过原生 `POST /v1/sandboxes` 创建、原生 `/v1/sandboxes/:id/proxy/3080/…` 触发清理，验证两个挂载点的只读/可写标记，拒绝嵌套挂载。对只读根下的 `mothership`、UUID 两级逐项 lstat 并拒绝符号链接，比较目标目录与可写挂载的设备号和 inode；清除（含隐藏文件，符号链接不跟随）后重新读取目录，返回与尝试匹配的空目录回执。仅在保存回执且确认维护实例已销毁后返回 204；202 `{ "state": "pending" }` 表示继续轮询同一个 DELETE。502/503 不能当作成功，持久化任务支持后台恢复和相同请求重试。保留 UUID 的空挂载目录和 SQLite 完成回执。维护实例不占成员名额（因此池满仍能清理），使用 300 秒原生自清理租期，每个工作台同一时间只推进一个操作。当前协调部署仍为单 Cluster 进程。

清理任务未完成时，节点的目录根、池、direct 地址、传输模式和 tunnel 路由均受锁保护，节点不能删除。控制层须从工作台首次使用节点时就保留物理节点和目录根，直到清理完成。清理、受管租期和旧数量关联的定时任务独立推进，关闭时等待所有已接受操作。
