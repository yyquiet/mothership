# OpenSandbox Cluster 上游与本地维护

- 上游：[yyquiet/opensandbox-cluster](https://github.com/yyquiet/opensandbox-cluster)
- 导入基线：[`775986f8c612854fdb3647b5813a2cf4b866689f`](https://github.com/yyquiet/opensandbox-cluster/commit/775986f8c612854fdb3647b5813a2cf4b866689f)（`main`，版本 `0.1.0`）
- 许可证：[Apache-2.0](LICENSE)

这是存放在 Mothership 仓库内的本地源码副本，供后续修改。导入保留了上游版本文件、锁文件、迁移、Dockerfile 和测试；没有嵌套 Git 仓库。上游 GitHub 工作流保留为参考，位于子目录，不会在 Mothership 根仓库自动运行。

Cluster 是独立进程，使用自己的 Bun 锁文件和 SQLite。从此目录运行 `bun install --frozen-lockfile` 和 `bun run precheck`，需使用上游 `package.json` 要求的 Bun 版本（当前为 1.4.3 或更高）。本目录是 Cluster 镜像的构建上下文。Mothership 通过服务 API 与 Cluster 通信，根 workspace 不安装 Cluster 的依赖。

本分支与上游独立维护，按各自协议分别开发和验证。不要把本地运行数据、凭据或依赖目录一并导入。

## 通用本地扩展

- 已有 v2 受管绑定支持 `POST /api/v2/sandboxes/{sandboxId}/start` 和 `POST /api/v2/sandboxes/{sandboxId}/restart`，仅限服务调用。仅允许处于 `active` 或 `draining` 的节点操作已有实例，停用节点返回 503 `SERVER_DISCONNECTED`。两种分配模式均保留原容器、节点、配额和租期。启动已运行实例返回 `changed: false`，重启会中断进程。成功返回 `sandbox_id`、`provider_sandbox_id`、`state`、`changed`。操作结果未知时先检查状态，避免重复重启。
- 节点侧运行时扩展由独立 Server 镜像 `ghcr.io/yyquiet/opensandbox-server:v0.3.1` 提供，包含 `GET /v1/sandboxes/{id}/runtime`、`POST /v1/sandboxes/{id}/start` 和 `POST /v1/sandboxes/{id}/restart`。查询通过已有受管代理，写操作校验创建尝试标识。此目录中的旧版节点构建文件不包含该扩展。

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

## 独立错误契约与运维端语言

新增可见失败时先查 [error-contract.ts](error-contract.ts)。服务与 Web 各自构建此纯数据和校验入口，Dockerfile 的两个阶段都要复制它。复用已有大写下划线码，处理建议不同才增加码或按码登记的 reason。服务与客户端均通过 publicParams 逐字段投影。新字段均为可选，不改 SQLite，不将文本用于身份判断、重试或状态恢复。

| 入口 | 公开信号与处理 | 回归用例 |
| --- | --- | --- |
| 池、节点、隧道、数量分配 | 保留 HTTP 状态及原有 error.code、error.message。通过 error.details.params.reason 区分配置、容量、占用与连接问题。隧道冲突仍为 409 和 INVALID_REQUEST。健康检查仍返回节点记录，lastErrorCode 根据观察状态产生，lastError 只保留安全摘要 | src/__tests__/business-errors.test.ts、tunnel-config-service.test.ts |
| v2 创建、租期、回收及历史清理 | LEASE_LIMIT 的 limit 为池最大租期秒数。CREATE_FAILED 和 NODE_REQUEST_FAILED 可带 400–599 的 upstreamStatus。节点启动与拉取失败仅公开审核过的原因。202 和 uncertain 保留预留并对账，禁止重放。列表及详情的 failure_code 按当前状态和是否有失败记录生成。清理核对回执，重复清理返回 204 | managed-lifecycle.test.ts、native-create-rejection.test.ts、business-errors.test.ts |
| v1 条件创建 | 保留 If-None-Match、If-Match。仅转发前拒绝或节点明确拒绝时释放绑定并返回 X-Cluster-Create-Rejected。转发超时、断连及无法判定的响应保留预留，按 attempt 元数据对账，不重发。原生 202 携带有效 id 时已确认创建，运行状态另查。旧版代理的超时拒绝头不能证明创建失败 | sandbox-management.test.ts、count-recovery.test.ts、web/__tests__/client.test.ts |
| HTTP 原生代理、WebSocket、FRP、下载 | 代理自有错误带 X-Cluster-Error: true，节点不能设置该头和创建拒绝头。透传原生响应字节、状态与流，保留 ETag。WebSocket 握手拒绝增加码，升级后保留帧与关闭码。FRP 保留 reject、reject_reason、unchange。TOML、gzip 和健康探针保持原格式 | node-admin-proxy.test.ts、http-stream-proxy.test.ts、websocket-proxy.test.ts、frp-plugin-service.test.ts、skill-downloads.test.ts |

[Web 客户端](web/api/errors.ts) 只消费当前来源允许的信号。旧代理无来源标记时按节点失败展示，节点 401 不清除 Cluster 登录。缺参时使用完整摘要，未知码只保留审核过的原文。详情显示可用的 HTTP 状态、码和本次 X-Request-Id，历史记录不借用查询编号。API 与 FRP 日志省略正文和异常堆栈。禁止将异常、原生命令、凭据或环境变量写入诊断。

[错误模板](web/errors.ts) 每个键同时维护中文和英文。普通中文文案使用 [t](web/i18n.ts)，英文维护在 [en-US.json](web/en-US.json)。浏览器首次按偏好顺序选择支持的语言，默认中文。登录页、顶栏和弹窗可独立切换，同源标签通过 opensandbox-cluster-language 同步。保存结构化错误，渲染时翻译，语言不得影响查询依赖、表单值或请求次数。

在本目录运行 `bun install --frozen-lockfile`、`bun run precheck`。检查包含前后端类型、码表、双语模板、参数、旧响应及协议测试。另在装有 agent-browser 的环境执行 `NODE_ENV=test bun web/__tests__/errors.browser.mjs`，使用构建产物、回环服务、内存 SQLite 和模拟节点，验证桌面、手机、弹窗、跨标签、在途请求、错误编号、输入和筛选保留及防重复创建。真实部署、节点和控制层适配须分别验收。
