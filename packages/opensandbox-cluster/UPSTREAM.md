# OpenSandbox Cluster 上游与本地维护

- 上游：[yyquiet/opensandbox-cluster](https://github.com/yyquiet/opensandbox-cluster)
- 导入基线：[`775986f8c612854fdb3647b5813a2cf4b866689f`](https://github.com/yyquiet/opensandbox-cluster/commit/775986f8c612854fdb3647b5813a2cf4b866689f)（`main`，版本 `0.1.0`）
- 许可证：[Apache-2.0](LICENSE)

这是存放在 Mothership 仓库内的本地源码副本，供后续修改。导入保留了上游版本文件、锁文件、迁移、Dockerfile 和测试；没有嵌套 Git 仓库。上游 GitHub 工作流保留为参考，位于子目录，不会在 Mothership 根仓库自动运行。

Cluster 是独立进程，使用自己的 Bun 锁文件和 SQLite。从此目录运行 `bun install --frozen-lockfile` 和 `bun run precheck`，需使用上游 `package.json` 要求的 Bun 版本（当前为 1.4.3 或更高）。本目录是 Cluster 镜像的构建上下文。Mothership 通过服务 API 与 Cluster 通信，根 workspace 不安装 Cluster 的依赖。

升级时，以记录的基线比较上游改动，合入后保留 Mothership 补丁，并更新本文的基线和差异。不要把本地运行数据、凭据或依赖目录一并导入。

## 通用本地扩展

- 独立运维页使用 `crypto.getRandomValues()` 生成新建沙盒的默认 UUID v4，兼容不提供 `crypto.randomUUID()` 的内网 HTTP 环境。
- 资源池的通用 `tags` 字符串数组通过 v1 池 CRUD 保存；最多 32 项，每项不超过 64 字符，无控制字符，去重后保存。更新未提供 tags 时保持原值，显式空数组表示无标签。迁移前记录为 null，新创建的记录默认空数组；用途、保留前缀、分类迁移与内置身份由消费方解释和管理，Cluster 不提供应用专属规则。

- `POST /api/v2/pools/:poolId/sandboxes` 同时支持数量和资源调度，`server_id` 可固定节点。原生单实例限制与池的容量预留分别处理；明确拒绝才释放预留，未知结果通过 attempt 元数据恢复，不盲目重发。租期由请求或池配置提供，没有应用专属的默认容量、默认时长或使用期限上限。
- `DELETE /api/v2/sandboxes/:sandboxId/released-history` 只消费与 pool/server/provider 四元组匹配的 released 记录，不联系原生节点；服务调用不能带浏览器 Origin 或 Fetch Metadata。
- `GET /api/v1/sandboxes/:sandboxId/ws/:port/*` 提供通用 WebSocket 帧转发，按当前绑定、租期和节点凭据限制目标。应用请求头按通用代理规则传递，剥离控制服务凭据、Cookie、跳跃头和握手专用头，不识别应用协议头名称。
  单条消息和发送排队阈值均为 100 MiB。转发较大帧时允许 Bun 在缓冲区内排队发送；只有丢帧或超过配置的缓冲上限才关闭连接，排队本身不视为断连。

## 定向节点管理

`GET /api/v1/servers/:serverId` 返回节点配置 ETag。标签覆盖节点、池、连接、凭据、存储根与传输模式，不受名称或健康探测时间影响，不暴露原始凭据。

在已有 `/api/v1/servers/:serverId/proxy/*` 上，自动化管理调用可显式发送 `X-Cluster-Native-Admin: true` 和精确的 `If-Match` ETag。它仍要求 Cluster 服务 Bearer，禁止浏览器 Origin / Fetch Metadata；配置变化返回 412。该通道可在任意调度模式下调用原生节点，不占受管实例名额，调用者负责原生实例的超时、回收和业务状态。普通无绑定的资源节点代理仍被拒绝，受管创建仍走池的容量和租期规则。控制头不会传给原生节点。

原生 HTTP 代理将重定向响应原样交给调用方，不自动跟随，避免节点凭据被带到其他地址。

原生 HTTP 代理对 `text/event-stream` 响应取消服务器空闲超时，并在收到响应头后取消上游响应总时限，避免无事件时重复断连。收到响应头前仍受响应时限保护，普通 HTTP 保持原有响应时限和取消语义；事件流调用方断开会取消上游请求。

Cluster 不拥有工作台、组织、成员、数据目录约定、业务清理状态或应用内置资源策略；这些由消费方持有，并通过上述通用能力实现。独立服务的测试也不使用消费方的目录或镜像约定。
