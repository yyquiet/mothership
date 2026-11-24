# 开发问题与决策

## 2026-11-22

| 问题 | 决策 |
| --- | --- |
| 源码导入会让后续功能提交难审阅 | 原样导入 Cluster 并单独提交；控制层骨架与功能计划也分别提交。V1 开发在 `codex/mothership-v1`。 |
| Cluster 的 HTTP 代理不会升级 WebSocket | 保留 Cluster 独立部署。转发使用显式受控入口，控制层仍负责组织、成员、浏览器会话与撤权。 |
| 机器上已有 FenixAgent 和 DSH 容器 | 使用独立的测试进程和临时库，不修改正在使用的容器、数据库及密钥。 |
| Elysia 的 WebSocket 适配会把部分文本帧解析成数字或 JSON | Cluster 的服务入口用 Bun 原始 WebSocket 转发；普通 HTTP 继续交给原 Elysia 应用。只暴露绑定沙盒端口，实时语义用本地节点测试，生产节点和 FRP 尚未验证。 |
| Better Auth 的组织插件不是本项目的完整授权模型 | Better Auth 管账号、密码和会话；组织、成员、邀请由 identity 包持有。邀请令牌只存哈希，消费与账号/成员创建在一个事务内。首期发出邀请后由管理员复制链接分享，无邮件服务依赖。 |
| 并发写入不能用 JavaScript Date 比较 PostgreSQL 的微秒时间戳 | 启动用状态与持久化的实例 ID 做原子比较。Cluster 结果不确定时只查同一 ID；暂不自动创建替代实例。停止保留数据只在明确验证持久存储后启用。 |
| OpenSandbox Server v0.3.0 strips browser Cookie and rewrites Host at its proxy | DSH remains on sandbox loopback. A narrow authenticated relay in the image exchanges the stock launch token and forwards HTTP and session frames; the platform holds the DSH cookie and sends it under an internal header. The browser receives its own per-workspace cookie. |
| 出现版本、受众和下架逻辑重复 | 由 publications 包统一负责资源 ID、版本 ID、受众及发布记录。按类型和组织查找；内容不覆写。下架最新版本不回滚默认，仍有效的旧版本可供有权限的 Agent 引用。 |
| 资源上游秘密不能进入可执行命令的成员沙盒 | 模型经过受限 LiteLLM 服务身份，MCP 经过固定端点登记和服务凭据。运行凭据独立于浏览器会话和工作台代理凭据，从实例 ID 派生，只有本实例、本组织和本成员的权限；可见性或成员状态变化会阻断新调用，平台转发中的流周期检查授权。 |
| MCP Session ID 不能充当成员身份 | 平台把上游 ID 换成随机句柄，绑定发布版本和实例凭据。会话由单进程内存保存，重启要求重连；首期只部署一个控制层实例。 |
| OpenSandbox Server v0.3.0 要求显式入口 | Cluster 客户端传入 `node /opt/mothership/relay.mjs`。OpenSandbox 的端口代理仍然去除浏览器 Cookie；只走中继约定的内部头。 |
| DSH rc.5 两个模型插件实例会争抢内置模型目录；MCP 凭据模板启动时不可用 | 覆盖原 `llm-pi-ai` 行的启动配置，保留原生模型和插件管理界面。MCP overlay 只保存沙盒自身的受限凭据。未验证全部个人 providers 与企业配置编辑组合。 |
| DSH 默认模型只能在会话层落地；preset 无隐藏历史版本的开关 | 小型 Cordis 插件用原生会话模型选择事件记录空白会话的默认值；成员之后可手动切换。仍获授权的历史 Agent 以明确标签保留在原生选择器。旧版本失效后会拒绝对应 preset；未新增定制的迁移提示。 |
| 四类企业资源此前只在 DSH 启动时装配 | 固定镜像启动一个 Cordis 插件，用成员清单串行同步、按版本增量注册。模型复用 pi-ai 并仅在镜像构建时打包随发行版提供的配置解析器；Skill 以完整目录上架；MCP 就绪后注册依赖它的 Agent。只有全部应用才显示「已同步」，失败自动重试。 |
| 模型换版后 Agent 在工作台消失 | Agent 固定引用具体模型版本。发布新模型版本本身不移除 Agent；下架旧版或撤销其网关授权后，管理页显示失效依赖，可从原定义发布新 Agent 版本。保持显式下架，不自动迁移旧会话。 |
| 下架后重新发布会换版本 ID，无法恢复旧引用 | 四类资源支持恢复原版本，保留 ID、定义和首次发布时间，并记录恢复操作。沿用当前发布范围和运行权限；恢复旧版不覆盖默认版本。 |
| 登录页只有默认表单卡片，缺少品牌层次 | 采用深绿与暖白双栏、资源轨道示意和独立登录表单；手机收起插图，小高度桌面压缩留白。复用 Ant Design，登录页面归 identity，应用负责身份刷新和分流；共享主题与品牌归 ui。 |
| 登录使用私有绿色主题，后台仍是蓝色，页面配色分叉 | 把主题、CSS 变量、品牌和页面组件集中到浏览器包 ui，根节点统一注入，覆盖浮层。规范写入 CLAUDE.md 与界面文档，check:ui 拦截页面硬编码配色和私有 Provider。后台、邀请和成员入口同批统一；DSH 与独立 Cluster 仍由上游维护。 |
| 双节点本地卷没有可验证的粘性调度 | 默认不开启持久停止。仅在所有可调度节点能挂回同一路径时启用；停用身份立即撤权，启用已验证持久化的部署会异步释放计算，未验证持久化的实例等租期回收。 |
| Cluster 创建结果不明确时可能无法区分请求尚未落地和确实不存在 | 保留原实例 ID，查询并等待 Cluster 状态，避免重复创建。长时间无结果需要运维核对；尚未提供后台自动解除这一状态的动作。 |

## 已验证

- 独立 PostgreSQL：邀请重放、跨组织拒绝、最后管理员保护、并发沙盒分配、成员停用、不可变版本、Agent 依赖权限、授权清单、模型流式改写、MCP 调用与会话隔离。
- 浏览器与端口链路：真实 DSH Docker 镜像经过工作台中继和模拟 Cluster 打开原生 UI；浏览器会话交接和撤权后的 HTTP 拒绝、已开 WebSocket 关闭另有自动用例。真实 OpenSandbox Server **v0.3.0 direct** 节点通过本地 Cluster 验证创建、就绪、Cookie 交换、原生 HTML 和 `/api/remote.mux` 握手。随后用真实成员登录、PostgreSQL、控制层、Cluster、节点和同一个 DSH 镜像串起整条链路，再次验证四类资源及已连接成员的撤权。
- 原生 DSH 运行：使用模拟企业入口提交企业 Agent 会话，记录确实向企业模型发请求，提示包含 Agent 指令和 Skill 目录，MCP 工具完成调用并返回对话；不消耗实际模型额度。镜像的诊断与进程重启也通过实测。 热更新回归覆盖空工作台发布、MCP 暂时不可用与恢复、版本切换、撤权及同一 DSH PID 的模型调用；客户端原生 Agent 目录通过页面刷新获取。
- 持久化：真实 direct 单节点，用独立目录挂载 `/data`，释放容器、创建不同实例、回挂同一目录并读回见证文件。没有用现网 FenixAgent 容器、数据库或密钥。

## 试点前剩余项

- 在实际企业域名和选定的生产池完成浏览器、FRP 和真实 LiteLLM/MCP 的合并验收；按自己镜像仓库的 digest 固定部署。验证跨节点挂载隔离、完整会话/上传恢复和租期自动回收。现有单节点见证文件测试不等价于这些验收。
- 管理页能发布新版本、修改受众、下架、恢复上架和查询成功操作历史；独立 Agent 草稿页、逐成员影响预览、资源反向引用报表和全域审计尚未实现。当前只能诊断失败或读版本记录，未归集全量操作及调用审计。
- 根工作区全套 12 个用例、Cluster 6 个相关用例、两者类型检查均通过。本次前端生产构建通过，Vite 对首包大小有提醒。单次原生链路验证不代表并发负载和长会话容量；上线前按选定镜像和工具负载测量。

## 服务端分层与本机体验

| 问题 | 决策 |
| --- | --- |
| 「小包」没有可重复使用的判断标准 | 八个控制层功能包的入口统一只做装配和导出；按实际职责建立路由、服务、仓储和适配器。Skill、MCP、Agent 等复用 publications 的发布存储，不为目录对称创建空仓储。未改变资源表结构、迁移或现有 API。 |
| 数据访问移动后仍需保留并发和事务语义 | 邀请创建账号时把原事务连接交给 Better Auth，接受与撤销保持组织锁优先；沙盒状态写入同时匹配旧状态和实例 ID，包括首次启动的空值。 |
| 原生页面中的插件合并 URL 经过节点后返回 404 | OpenSandbox Server v0.3.0 的 HTTP 代理把 `??插件列表&rev=...` 重编码为键值对。DSH 镜像的 Mothership 中继只恢复 `/plugins/` 上符合该格式的查询，保留其他请求的现有行为。没有改 DSH 或节点源码。 |
| 需要一套不影响日常环境的体验实例 | 启动独立的 PostgreSQL、Cluster 数据库、OpenSandbox Docker 节点和控制层，浏览器从本机 `http://localhost:39225` 进入。预置一个组织、平台管理员、邀请加入的普通成员、成员沙盒及四类演示资源。只模拟模型与 MCP 上游；体验账号只保存在本机私有文件中。沙盒未启用持久挂载。 |

独立 PostgreSQL 上 `bun test app` 通过 13 个用例（含插件 URL 回归测试），`bun run typecheck` 和 `bun run --cwd app build:web` 通过。浏览器验证管理员进入管理页，普通成员进入原生 DSH、选择项目助手与体验模型，确认模型请求含 Agent 指令和 Skill 目录、MCP 工具实际调用、回复显示在会话中。

首批体验验证手选模型后才发消息，漏掉了标准会话的首次默认选择。新成员的授权清单和 DSH 模型列表已含网关模型，但原厂默认仍是未配置的 `deepseek-official/deepseek-flash`。中继在开放工作台前通过原生设置接口初始化无偏好的成员，跳过已保存偏好或可用的原厂默认，继续保留定制 Agent 和已有会话的模型选择。这样成员可以继续使用原生模型选择和保存功能。

## 2026-11-24 Compose 部署

| 问题 | 决策 |
| --- | --- |
| 主服务和 Cluster 从源码启动，PostgreSQL / 节点各自手工运行，缺少完整交付入口 | `compose.dependencies.yaml` 集中管理依赖；`compose.yaml` 通过 include 复用，增加 API、迁移 / 管理员初始化和 Nginx 前端。源代码开发只启动依赖，再用 `bun run dev:stack` 运行主服务。 |
| 主服务没有静态前端托管，且工作台需要独立的 Cookie 和 WebSocket | 完整部署用 Nginx 服务 Vite 产物，同源 `/api` 转到 API；工作台保留独立监听器和域名，不修改 DSH。开发使用 Vite 的同源 API 代理。 |
| DSH 在宿主 Docker 中构建后，DinD 节点仍看不到镜像 | 启动脚本比较两个 daemon 的 image ID，按需保存 / 导入镜像，再注册资源池和节点。可通过 `DSH_BUILD=false` 使用已经匹配源码的预构建镜像；本机热更新镜像的 10 个受维护 mjs 文件哈希与当前源码完全相同，因此沿用该镜像，没有顺便升级 DSH 或 Node 基础镜像。 |
| Compose 网络下，嵌套沙盒把 `host.docker.internal` 经本机 DNS 解析到不可达地址 | 增加节点网络中的 runtime-proxy，沙盒通过固定的 DinD 网关访问，仅转发受平台鉴权的 `/api/runtime/`，不发布该端口。完整模式上游是容器 API，源码模式是 Docker Desktop 主机；生产可显式使用可达 HTTPS origin。 |
| 体验模型和 MCP 目前是宿主临时脚本，直接删除会破坏已有演示资源 | 将固定回复模型与演示 MCP 放入可选 demo profile；真实 LiteLLM 成为统一依赖。保留现有别名和凭据，成员体验无需付费模型。正式部署配置真实 provider，并可关闭 demo。 |
| 旧节点把约 29 GB 的 DinD 数据放在可写层，沙盒没有 `/data` 持久挂载 | 停止写入后完整迁移 Docker root、OpenSandbox SQLite 和工作区到具名卷；保留三个 provider ID。沿用原 vfs driver 与 172.17.0.1/16 bridge，避免新节点自动切换 driver 后看不到原容器。`SANDBOX_VERIFIED_PERSISTENCE` 保持 false，不把节点持久卷误称为成员重建持久化。 |
| 节点停止后，原内部容器 restart policy 为 no | 迁移前把当前三个运行中的沙盒设为 unless-stopped，确保节点 daemon 恢复时重新启动。未改变平台停止 / 删除语义；新建沙盒的节点重启恢复仍须按实际节点策略验收。 |
| 迁移不应重置账号、组织、发布资源或凭据 | 备份并恢复 PostgreSQL 与 Cluster SQLite，保留 Better Auth secret、Cluster 加密密钥、节点及上游凭据；原容器停止保留用于回滚。账号、秘密和备份只放被忽略的本机私有目录。 |

部署命令、配置、TLS、持久化边界和备份要求见 [部署说明](deployment.md)。本机最终验收和回滚记录在迁移完成后补充。

### 部署验收与本机切换结果

2026-11-24，本机已切换到仅依赖 Compose 模式，入口保留 `http://localhost:39225`，工作台 39226、源码 API 39227。Bun watcher 与 Vite 由 `bun run dev:stack` 同等脚本启动，后台进程 PID 保存在原体验目录的 `compose-dev.pid`。原账号与新生成配置的管理员身份一致；体验账号文件已复制到被 Git 忽略的 `deploy/private/体验账号.md`。

- 六个依赖容器（PostgreSQL、Cluster、OpenSandbox 节点、LiteLLM、demo、runtime-proxy）均健康；未运行容器版主服务或 Nginx。旧 `mothership-preview-postgres` / `mothership-preview-node` 已停止，保留用于回滚；Fenix 服务未改动。
- 恢复后仍有 4 个账号、2 个组织、3 个工作台，三个 provider ID 均未变化。三个 DSH 诊断均为 ready / current，清单均有 1 个模型、1 个 Skill、1 个 MCP 和 2 个 Agent。普通成员重新登录、原生模型目录、Agent 目录及 HTTP / WebSocket 均通过。
- 从原成员沙盒经新 runtime-proxy、源码 API、真实 LiteLLM 容器完成固定回复的 SSE 请求、MCP 初始化和工具调用；无凭据的清单请求被拒绝，代理不能访问组织管理 API。没有调用付费模型。
- 使用隔离的空白数据卷、默认 172.30.0.1 网桥和独立端口验证完整 Compose：迁移、管理员、前端、新组织邀请、新成员沙盒、DSH 交接、HTML、WebSocket 和资源回调均通过。构建了 API / Web / Cluster 镜像；DSH 使用与源码哈希一致的预构建热更新镜像。两个临时验收项目及其卷已清理。
- `bun run typecheck`、`bun run --cwd app build:web`、两种 `docker compose config --quiet`、Shell 语法与 diff 检查通过。在 Compose PostgreSQL 的独立 `mothership_compose_test` 库运行迁移和 `bun test app`，17 pass / 0 fail。Vite 仍有既有首包体积提醒。

验收中修正了两个启动问题：Bun 的 `--cwd app` 会影响相对 env 文件路径，因此开发脚本统一使用绝对路径；依赖模式没有长期服务依赖初始化任务，Compose `--wait` 会把已成功退出的任务当作未运行，因此先以 `run --rm` 执行注册，再等待长期服务。迁入的五个已有卷设置 `EXTERNAL_VOLUMES=true`，避免误删和重复创建。

### 本机备份与回滚

备份目录由 `deploy/private/backup-current` 指向，包含 PostgreSQL 迁移前最终 dump、Cluster 最终 SQLite、原部署密钥和三个沙盒的 `/data` 压缩包。原节点容器还保留完整旧 DinD 数据，因此当前额外保留约 29 GB 的旧副本。新运行数据在 `mothership-postgres`、`mothership-cluster`、`mothership-docker`、`mothership-opensandbox`、`mothership-workspace` 中。私有配置及备份均未提交 Git。

回滚前先备份新环境：切换后的新操作只在新 PostgreSQL 中，直接启动旧库会回到切换时的状态。停止源码进程和新依赖后，才能启用旧容器，避免端口和同一沙盒实例同时运行：

```sh
preview=$(cat /private/tmp/mothership-preview-current)
kill -TERM "$(cat "$preview/compose-dev.pid")"
./scripts/stack stop deps
docker start mothership-preview-postgres mothership-preview-node
# 若切换后有新业务数据，先把最新 dump 恢复到旧 PostgreSQL，再启动旧主服务。
node "$preview/launch.cjs" "$preview" cluster "$PWD/packages/opensandbox-cluster" "$(command -v bun)" --env-file="$preview/cluster.env" src/index.ts
node "$preview/launch.cjs" "$preview" api "$PWD" "$(command -v bun)" --env-file="$preview/demo.env" app/server/main.ts
node "$preview/launch.cjs" "$preview" upstream "$PWD" "$(command -v bun)" --env-file="$preview/demo.env" "$preview/preview.ts"
```

正常继续使用新方案无需执行回滚。依赖启动 `./scripts/stack up deps`，主服务启动 `bun run dev:stack`；已有匹配镜像可用 `DSH_BUILD=false` 跳过重复构建。Node daemon 的备份和恢复必须保持同一 storage driver；卷持久化不替代成员沙盒的重建 / 租期和节点重启恢复策略。

## 2026-11-24 服务命名与资源直连

Compose 服务统一改为 `sandbox-cluster`、`sandbox-node`、`model-gateway`，移除 `demo` 和 `runtime-proxy`。模型供应商凭据及 MCP 端点由部署者配置。本机已按仅依赖模式重启，保留原端口与五个具名卷。

在本机 OrbStack 中复现了旧沙盒默认 bridge 回退到公共 DNS、将 `host.docker.internal` 解析到不可达地址的问题。节点启动时改为幂等创建 `mothership-sandboxes` 自定义 bridge，通过 Docker 内置 DNS 继承节点的解析路径。沙盒直接访问 `http://host.docker.internal:<API_PORT>`，不固化 Wi-Fi IP；各沙盒保留独立端口空间，避免共用 host 网络时 DSH 固定端口冲突。

迁移前备份 PostgreSQL、部署配置、沙盒元数据及三个沙盒的 `/data`。备份位置由被忽略的 `deploy/private/direct-migration-state.json` 记录。三个已有沙盒保留原容器 ID，迁入新网络；为兼容旧容器创建时固化的 origin，在平台自有 relay 入口覆盖旧地址，该临时覆盖随旧沙盒替换而清除。没有修改原生 DSH 源码。源码服务从当前工作区启动，PID 和日志在 `deploy/private/dev.pid`、`deploy/private/dev.log`。

验证了三个已有沙盒的域名解析、直连授权清单、无凭据拒绝、DSH HTML 与 WebSocket，以及 Cluster 到各沙盒的 HTTP / WebSocket 转发。三个沙盒均为 `ready / current`。原 Fenix 环境未改动。
