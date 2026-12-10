# Docker Compose 部署

提供两套入口，共用同一组依赖定义：

| 入口 | 运行内容 | 使用场景 |
| --- | --- | --- |
| `compose.yaml` | 以下所有依赖 + Mothership API / 工作台代理 + Nginx 静态前端 + 数据迁移 / 管理员初始化 | 完整部署 |
| `compose.dependencies.yaml` | PostgreSQL 16、OpenSandbox Cluster、工作台和工具沙盒两个 OpenSandbox DinD 节点、LiteLLM、RustFS、节点注册和对象存储初始化任务 | 本地开发 |

主机需要 Docker Engine / Docker Desktop 和 Compose **2.20.0+**（使用 `include`），支持 Linux privileged DinD。源码开发另外需要 Bun。两个入口针对同一套状态，不能同时启动；切换前停止另一种模式的主服务。未引入 Redis、FRP 或邮件服务；内置节点使用 direct 连接，不使用 FRP。

## 首次完整部署

在项目根目录执行：

```sh
./scripts/stack init
# 编辑 deploy/private/compose.env，配置管理员邮箱和密码
./scripts/stack configure
./scripts/stack up deps
./scripts/stack verify-persistence
# 验证成功后，在私有配置设置 SANDBOX_VERIFIED_PERSISTENCE='true'
./scripts/stack configure
./scripts/stack up all
./scripts/stack status all
```

打开 `http://localhost:5173`，账号查看本机 `deploy/app.env` 中的 `ADMIN_EMAIL` / `ADMIN_PASSWORD`。初始密码随机生成，不输出到终端。系统管理员通过「用户管理」邀请注册，可暂不分配组织或同时加入一个组织；组织管理员通过「成员管理」邀请加入本组织。邀请链接手工分享，未配置邮件发送服务。登录后创建组织，在系统管理「模型网关」接入模型，使用系统身份测试通过后启用并授权组织，再为使用 DSH 的账号设置预算、发布企业资源和分配成员工作台。金额在上层按人民币元展示，与 LiteLLM 金额数值按 1:1 对应，不做汇率换算。模型目录初始为空，默认费用预算为 0；部署不会自动创建组织、模型或开放额度。接入只支持 OpenAI 兼容 Chat Completions 和 Anthropic Messages，供应商地址、模型 ID、密钥及 元 / 百万 Tokens 单价都在管理页维护。

部署不包含模拟模型或演示 MCP。旧 `MODEL_*` 配置不再生成静态 LiteLLM 模型，`LITELLM_MODELS` 仅供旧模块兼容，不控制系统目录。沿用旧演示环境时清理 `COMPOSE_PROFILES`、`DEMO_PORT` 和演示 MCP 配置，运行 configure 后按管理页重新接入真实模型。定制 Agent 不再选择或覆盖模型，沿用 DSH 当前模型。`preview/`、`demo/` 模型别名不可创建。MCP 在系统资源管理页在线配置，旧静态端点配置不再使用；旧 MCP 需重新保存、测试和发布后才能调用。

启动脚本负责：构建 Cluster、控制层资源初始化镜像 / 主服务（完整模式）、构建 DSH 与 stdio MCP runner 镜像、启动依赖并等待健康、分别把镜像导入工作台节点与工具节点内部独立的 Docker daemon、幂等初始化内置资源和对象存储，最后执行迁移、管理员初始化和主服务启动。首次构建需要联网下载依赖和镜像。DSH 使用已固定的上游版本，定义在 `packages/dsh-integration/image/Dockerfile`；镜像从仓库根构建，包含复用共享主题的外观插件，详见 [DSH 镜像说明](../../packages/dsh-integration/README.md)。只在宿主 Docker 中构建镜像不能让节点使用它，因此镜像导入不能省略。已准备好全部预构建镜像时，用 `STACK_BUILD=false ./scripts/stack up all` 跳过构建（镜像须先 pull / load）。只准备好匹配源码的预构建 DSH 镜像时，可以用 `DSH_BUILD=false ./scripts/stack up all`（或 deps）跳过 DSH 构建；节点中已有相同 image ID 则跳过导入。匹配当前源码的 runner 镜像可通过 `MCP_RUNNER_BUILD=false` 跳过构建；`STACK_BUILD=false` 会同时跳过这两类构建。

`init` 不覆盖已有配置。私有文件 `deploy/private/compose.env`、`deploy/app.env`、`deploy/sandbox.toml`、`deploy/daemon.json` 被 Git 和构建上下文排除。修改私有配置的格式为 `KEY='value'`，再运行 `configure` 派生配置。不要只改生成的 app.env 或 TOML；下次 configure 会重写。保留已有 `BETTER_AUTH_SECRET`、`CLUSTER_ENCRYPTION_KEY`、`LITELLM_SALT_KEY`、`LITELLM_DB_PASSWORD` 和各服务密钥，否则现有会话、沙盒凭据和节点加密数据无法继续使用。

从旧服务名 `cluster` / `node` / `gateway` 升级时，先用旧配置停止服务，更新后运行 `./scripts/stack configure` 再启动。核实原地址、目录和持久卷后再迁移节点。初始化保留 Cluster 中已有的名称、租期、容量、连接、凭据和启停状态，仅补齐缺失资源；允许保留同用途的合法迁池，内置用途冲突或重复登记节点连接会停止。修改节点连接或凭据时，应同步核实原生服务配置，再通过对应管理页更新，重复部署不会用初始配置覆盖已保存的值。旧密钥失效时仍可单独更新密钥；真实容量调整继续核实原生清单。

## 本地源码开发

```sh
./scripts/stack init   # 已配置时跳过
./scripts/stack up deps
./scripts/stack verify-persistence
# 验证成功后，在私有配置设置 SANDBOX_VERIFIED_PERSISTENCE='true'
./scripts/stack configure
bun install --frozen-lockfile
bun run dev:stack
```

`dev:stack` 加载 `deploy/app.env`，运行迁移和管理员初始化，再同时启动 Bun API watcher 与 Vite。前端同源转发 `/api` 和 `/health`，工作台仍通过独立端口访问。Ctrl+C 停止主服务和 Vite，依赖继续运行。保留原有 `bun run dev` 供自行管理环境变量的开发方式。

| 本机入口 | 默认端口 | 内容 |
| --- | --- | --- |
| 控制台 | 5173 | 完整模式 Nginx；开发模式 Vite |
| API | 3000 | 本地开发或内部资源接口 |
| 成员工作台 | 3001 | `<workspace-id>.localhost:3001`，包含 WebSocket |
| PostgreSQL | 15432 | 数据库 mothership，用户 mothership |
| sandbox-cluster | 19228 | 运维 API，Bearer 鉴权 |
| sandbox-node | 19229 | 工作台节点 API，独立凭据 |
| tool-sandbox-node | 19429 | 工具沙盒节点 API，独立凭据 |
| model-gateway | 14000 | LiteLLM 模型网关，服务密钥 |
| rustfs | 19000 / 19001 | 私有 S3 API / RustFS 管理控制台 |
| 工作台节点端口池 | 19230–19330 | 工作台内部沙盒映射，应用经 Cluster 访问 |
| 工具节点端口池 | 19430–19530 | 工具沙盒映射，与工作台独立 |

依赖端口只绑定主机 `127.0.0.1`。完整模式容器用服务名访问 PostgreSQL / Cluster / 网关 / RustFS；源码主服务使用映射端口。OpenSandbox 返回节点 DNS 名 `sandbox-node`，Cluster 能在 Compose 网络中解析。

DSH 沙盒运行在 `sandbox-node` 内部的 Docker 网络中。节点启动脚本幂等创建 `mothership-sandboxes` 自定义 bridge，OpenSandbox 将新沙盒接入该网络，通过 Docker 内置 DNS 转发到节点的解析器。默认 bridge 会过滤节点的回环 DNS 并回退到公共解析器，无法可靠解析 `host.docker.internal`；自定义网络保留这条解析路径，同时让每个沙盒拥有独立的端口空间。

默认 `MOTHERSHIP_RESOURCE_ORIGIN=http://host.docker.internal:<API_PORT>`：开发模式直连主机 API，完整模式直连主机发布的容器 API 端口。地址保留为域名，不保存 Wi-Fi IP；请求由 Mothership API 核验沙盒凭据与成员资源权限。默认适用于支持该宿主域名的 Docker Desktop / OrbStack；Linux 或远程节点须配置可解析、可达的 `MOTHERSHIP_RESOURCE_ORIGIN`，生产建议使用 HTTPS。开发 API 绑定 `0.0.0.0`；开发机应使用受控网络。不要使用沙盒内的 localhost。

升级后运行 `./scripts/stack configure` 并重建节点容器，加载新的网络配置；已有沙盒保留创建时注入的 origin 和网络，需要单独迁移后才能移除旧部署中的代理容器。`SANDBOX_BRIDGE_CIDR` 继续配置 DinD 默认 bridge，迁移已有节点数据时保留原值。

## 域名、网关与企业 MCP

发布前在私有配置设置：

- `MOTHERSHIP_URL=https://console.example.com`：控制台的真实 origin；反向代理到 Web 端口。
- `WORKBENCH_DOMAIN=workbench.example.com`、`WORKBENCH_HTTP=false`、`WORKBENCH_PUBLIC_PORT=443`：为 `*.workbench.example.com` 配置 DNS/TLS。`WORKBENCH_PORT` 仍用内部主机监听端口，例如 3001。工作台反向代理到该端口，保留原始 `Host`，允许 WebSocket Upgrade，关闭响应缓冲。
- `MOTHERSHIP_RESOURCE_ORIGIN=https://console.example.com`、`MOTHERSHIP_INTERNAL_HTTP=false`：沙盒通过受鉴权的 API 获取四类资源和调用网关；此域名必须能从沙盒解析并访问。
- `MOTHERSHIP_SKILL_ARTIFACT_DIR`：源码模式的持久制品路径，默认 `data/skills`；完整模式固定挂载 Skill 具名卷到 `/data/skills`。反向代理的请求体上限须至少 256 MiB，覆盖 200 MiB 批量文件及封装开销。
- `MOTHERSHIP_MCP_RUNNER_IMAGE`：默认 `mothership-mcp-runner:1.0.0`，由 `packages/mcp/runner` 构建，内置 Node 与 uv。脚本将默认镜像导入工具节点；自定义环境须保留同一 runner 启动协议并预先导入所有工具节点。HTTP 端点、认证、stdio 命令/参数/环境变量在系统管理页配置。不要把主机 localhost 写为容器内可访问的上游地址。

运行与诊断页的退出码、有限 stderr 类别依赖匹配当前源码的 runner `/diagnostics` 协议。升级时重建并导入所有工具节点，只有宿主上构建镜像还不够；现有旧实例不会自动变更。自定义/旧 runner 缺少该诊断协议时，连接握手仍可工作，界面显示无退出码或诊断记录。结束运行会话不等于停用 MCP；阻止后续使用需要停用或撤权。

默认绑定适用于主机上的 TLS 反向代理。入口代理要覆盖客户端伪造的转发 IP 头。只运行一个 Mothership 实例；当前 MCP 会话保存在单进程内存中，尚不支持多副本共享会话。升级前备份数据库和节点数据；生产可设置 `APP_IMAGE`、`WEB_IMAGE`、`CLUSTER_IMAGE`、`CLUSTER_INIT_IMAGE`、`DSH_IMAGE` 为自己的版本标签并发布到镜像仓库，逐环境验证后使用 digest 固定。此方案是单机部署，容量不等价于多节点高可用。

## 工作台与企业资源

DSH 镜像的构建、验证和版本适配见[镜像说明](../../packages/dsh-integration/README.md)。生产按镜像仓库 digest 配置，保证各节点镜像一致。

手动部署静态前端时，运行 `bun run --cwd app build:web` 生成 `app/web/dist`。反向代理在控制台域名服务静态文件，前端路由回退到 `index.html`，同源 `/api/` 转发给控制层 API。控制台与成员工作台使用独立域名，工作台代理保留原始 `Host`，开启 WebSocket Upgrade，关闭响应缓冲。

### 本地原生工作台接入

在独立测试部署中完成端到端验证后，将 `MOTHERSHIP_LOCAL_WORKBENCH_RELEASE_DIR` 配置为应用可读的绝对目录。目录内的 `v1/` 保存引导脚本和发布清单，`releases/` 保存清单列出的发行物。完整模式通过 Compose 覆盖文件把此目录只读挂载到 `mothership` 服务，并在同一服务注入环境变量。启用前运行控制层的增量数据库迁移。摘除该变量并重新加载服务可关闭本地入口，已登记工作台和设备上的历史保留。

发布机使用 Node 24.24.0。在独立 checkout 安装启动器锁定的依赖，准备受管原生插件和启动器发行包。下面的暂存目录由本次构建独占；发布后将其中 `downloads/` 挂到 Mothership 配置的绝对目录。

```sh
bun install --frozen-lockfile
npm ci --prefix packages/local-workbench-launcher
release_stage=$(mktemp -d)
node packages/dsh-integration/image/build/local.mjs "$release_stage/managed" packages/local-workbench-launcher/node_modules
node packages/local-workbench-launcher/src/install/build-release.mjs "$release_stage/downloads" RELEASE_ID "$release_stage/managed"
```

每次发布使用新的 `RELEASE_ID`，并把上一版 `releases/RELEASE_ID/` 连同该目录内的清单保留在发布根目录。服务读取该清单，让发布切换前已读取旧清单的安装器继续下载原版本。macOS 和 Linux 入口使用系统 shell；Windows 入口使用 Windows PowerShell 5.1。无法复用合规 Node/npm 时，引导从国内镜像下载包含 npm 的 Node，并按锁定版本安装到当前用户目录。机器重启后在「我的工作台」的原卡片复制恢复命令。若本机实例身份已清理，在原卡片重新绑定；迁移会话历史需要保留该实例原有数据。

在构建机从仓库根目录执行下列命令。`stage` 指向临时目录，`releaseId` 换成此次发行的唯一标识。

```sh
bun install --frozen-lockfile
npm ci --prefix packages/local-workbench-launcher
stage=$(mktemp -d)
node packages/dsh-integration/image/build/local.mjs "$stage/managed" packages/local-workbench-launcher/node_modules
node packages/local-workbench-launcher/src/install/build-release.mjs "$stage/release" releaseId "$stage/managed"
```

发布 `$stage/release` 的内容，包括上述原生外观和企业资源插件。构建机安装的 Node/npm 不影响用户端引导安装私有运行时。

本地设备必须能访问 `MOTHERSHIP_URL` 指定的 HTTPS 控制台 origin。设备从该地址下载发布物、完成配对并主动建立 WSS 连接。浏览器通过 `l-<来源 UUID>.<WORKBENCH_DOMAIN>` 打开原生 DSH，此域使用同一工作台通配符证书。控制和数据通道必须到达同一个 Mothership 实例。长期连接代理须允许 WebSocket 升级并保留原始 `Host` 和 `Authorization`；工作台反向代理关闭响应缓冲。

| 公网入口 | 转发目标 |
| --- | --- |
| 控制台域 `/api/local-workbenches/v1/control`、`/api/local-workbenches/v1/data/<通道 UUID>` | 工作台监听端口，默认 3001 |
| 控制台域其他 `/api/`、`/downloads/local-workbench/` | 控制层 API，默认 3000 |
| `*.<WORKBENCH_DOMAIN>` | 工作台监听端口，默认 3001 |

完整模式的内置 Nginx 已处理前两行的分流；外层 HTTPS 入口仍需把设备的 Upgrade 请求传给控制台代理，并独立处理工作台通配符域。若控制台直接由外层 Nginx 分流，可在控制台的 server 中增加以下位置。其他 API 和静态文件沿用该 server 的配置。

```nginx
location ~ ^/api/local-workbenches/v1/(control|data/[a-f0-9-]+)$ {
    proxy_pass http://127.0.0.1:3001;
    proxy_set_header Host $http_host;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_http_version 1.1;
    proxy_buffering off;
    proxy_read_timeout 600s;
}
location /downloads/local-workbench/ {
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header Host $http_host;
}
```

### 云端工作台

沙盒默认每 5 秒检查企业模型、Skill、MCP 和 Agent 的更新。成员刷新 DSH 页面可读取最新预设。管理员在「成员工作台 → 诊断」查看计算实例、DSH 就绪情况与操作错误。运行中保存新配置会重启工作台并中断当前任务。停止的工作台下次启动时应用配置。

系统管理员在「工作台资源」和「沙盒资源」分别管理两类池、节点与实例。各有独立的「内置池」；工作台的默认节点名为「内置节点」，工具沙盒的默认节点名为 `tools-sandbox-node`，默认按数量调度、节点容量 10 个；工作台初始租期为 30 天、最长 3 年，工具沙盒为 30 分钟、最长 120 分钟。内置资源可编辑和暂停/恢复新分配，只禁止删除；已有名称、租期、容量等修改在重复初始化后保留。内置池下新增的普通节点仍可在无引用、清单已核实时移除。自建数量池可超卖计算资源；资源模式按节点核算 CPU、内存和存储预留，停止或保留工作台仍占存储。Docker 节点的存储预留用于分配与扩容，硬写入上限需要底层文件系统配额。节点清单不可用时显示已知数量下界，恢复连接后重新检查。

两类资源通过 `usage:workspace` 和 `usage:tool` 区分，约束只在 sandboxes 实现。自定义标签不能使用整个 `usage:` 前缀（包括大小写和全角变体）；池、节点、实例的两套业务接口双向隔离，跨域 ID 返回 404。实例列表直接读取匹配的 Cluster 绑定，节点离线仍可查看已知记录；未绑定原生实例不在业务清单展示，但其占用仍影响保守容量核算；需要核查时使用独立 Cluster 运维界面。

升级时先重建匹配源码的 Cluster，执行通用 tags 迁移，再启动新控制层。控制层自动将升级前 tags 为 null 的池一次性标为工作台用途；新建空 tags、未知或冲突用途的池不参与业务查询和分配。旧版 Cluster 缺少 tags 协议时控制层会明确报错，不会放宽隔离。

工具内置节点使用 `TOOL_CLUSTER_POOL` / `TOOL_NODE_ID` 和独立的 `TOOL_NODE_KEY`、端口、数据卷；源码主服务通过生成的 `TOOL_CLUSTER_NODE` 识别默认节点。工作台保留 `CLUSTER_POOL` / `NODE_ID`（生成 `CLUSTER_NODE`）。两边的标识不能相同。工具节点的 TOML 与 Docker 配置保存在 `deploy/private/tool-sandbox.toml` 和 `tool-daemon.json`；部署会校验两类端口段不重叠。stdio MCP 的测试及每个运行会话使用工具池独立分配，不挂载成员目录；DSH 镜像仅导入工作台节点，MCP runner 镜像仅导入工具节点。会话空闲 5 分钟或授权失效后回收，控制层每 10 秒重试未确认的回收；进程重启后依据持久租约清理遗留分配。

暂停资源池或节点后不再接收新计算分配；已有工作台仍可访问、停止和清理。平台暂停节点对应 Cluster 的 `draining`。原节点恢复调度后，可在同一数据位置重新启动。

`DSH_IMAGE` 默认是 `mothership-dsh:0.1.0`。`DSH_ALLOWED_IMAGES` 可追加逗号分隔的可信兼容镜像，须逐个部署到可调度节点并验证同一 UID 1000 引导、挂载和 DSH 服务。内置脚本仅导入默认镜像。`SANDBOX_CPU`、`SANDBOX_MEMORY_MB`、`SANDBOX_DISK_GB` 配置分配表单默认值。远程节点设置的原生最长租期须覆盖池的最长使用期限。

管理员可在资源的版本详情中下架或恢复指定版本。恢复保留原版本 ID、配置、发布范围与授权，引用该版本的 Agent 在所有依赖有效时重新可用；恢复历史版本不会将其设为默认版本。

## 数据、停止和更新

工作台的数据布局与持久化边界以[成员工作台持久化存储](../arch/workspace-storage.md)为准。工作台统一使用 `<workspaceRoot>/workspaces/<workspaces.id>/data` 挂载 `/data`，备份应覆盖整个 `workspaces/<id>/`。目录约定只由控制层 sandboxes 维护；Cluster 提供通用节点代理，不包含工作台业务表或清理接口。复用现有节点时，应先在节点容器内创建并校验 `workspaces/` 父目录为非符号链接的 root:root 0755 目录，再运行持久化验证；不要为更新目录初始化脚本而直接重启承载用户工作台的节点。

完整模式的 11 个具名卷分别保存控制层 PostgreSQL、LiteLLM 专用 PostgreSQL、Cluster SQLite、两类节点各自的 Docker、OpenSandbox SQLite 和数据根目录，以及 Skill 原始文件制品和 RustFS 数据。工作台卷名由 `DOCKER_VOLUME`、`OPENSANDBOX_VOLUME`、`WORKSPACE_VOLUME` 覆盖，工具节点对应 `TOOL_DOCKER_VOLUME`、`TOOL_OPENSANDBOX_VOLUME`、`TOOL_WORKSPACE_VOLUME`；另外保留 `POSTGRES_VOLUME`、`CLUSTER_VOLUME` 和 `LITELLM_DB_VOLUME`。Skill 卷通过 `SKILL_ARTIFACT_VOLUME` 指定，默认 `<COMPOSE_PROJECT_NAME>-skills`。配置会按 Compose 的实际默认值检查全部卷名不可重复。同机第二套环境必须使用不同的项目名、全部卷名和端口。设置 `EXTERNAL_VOLUMES=true` 时，原有八个卷须事先准备好；LiteLLM 独立使用 `LITELLM_DB_EXTERNAL_VOLUME=true`，启用时也须预建对应卷。Skill 独立使用 `SKILL_ARTIFACT_EXTERNAL_VOLUME=true`，启用时须预建制品卷；默认由 Compose 创建卷。

```sh
./scripts/stack stop deps       # 或 stop all；停止，不删除数据
./scripts/stack logs deps       # 或 logs all
./scripts/stack up deps         # 或 up all；重新构建和启动
# 原生 Compose，配置文件不要省略
# docker compose --env-file deploy/private/compose.env -f compose.yaml ps -a
```

保留数据的环境须保留所用具名卷。首次部署默认关闭 `SANDBOX_VERIFIED_PERSISTENCE`；关闭时服务端拒绝新分配。运行 `./scripts/stack verify-persistence` 在内置节点独占创建随机 UUID 目录，使用已导入的默认 DSH 镜像在两个独立容器间以 UID 1000 写入并读取 home、workspace、agents 三个目录的标记，再清理该探测目录。通过后在私有配置启用开关，执行 `./scripts/stack configure` 并重新加载控制层。每个远程节点须单独验证实际持久卷、容器重建与删除回执后才允许调度。

节点根目录及其 workspaces 父目录由运维独占，使用真实目录、root:root、0755。清理助手将整个节点根目录作为只读见证，其下不得有任何子挂载，包括其他 UUID 或无关分支的只读挂载。每个远程节点启用前须检查原生服务挂载命名空间的 `/proc/self/mountinfo`，并验证实际清理回执。有子挂载时助手拒绝确认清理，工作台记录保留；运维应核实挂载用途，安全迁出或卸载子挂载后重试。

启动脚本仅设置节点根目录与 workspaces 父目录元数据。成员容器只挂载 `workspaces/<id>/data` 到 `/data`；仅可信清理助手可挂载受控父目录，验证指定 UUID 的清理结果。停止、重启、到期及移出保留固定在原数据节点，节点离线时恢复连接后重试。移出时立即收回该组织访问，保留的工作台可在原账号重新加入后手动启动；选择删除会清理数据。显示处理中或报错时仍需读取进度或重试，收到原节点清理确认后记录才消失。

升级前备份数据库、RustFS 卷、Skill 制品、Cluster 和节点卷及私有配置，安排维护窗口。保留现有密钥与卷标识，执行 `./scripts/stack configure`。重建匹配当前源码的 Cluster、DSH 和 MCP runner 镜像、导入节点并补齐内置资源（`./scripts/stack up deps`），复验持久化。完整模式运行 `./scripts/stack up all`；源码模式运行 `bun run dev:stack`，两者均执行数据库迁移。升级保留已有工作台标识及其数据目录。

LiteLLM 固定使用 1.93.0，Compose 同时只读挂载 `deploy/litellm.yaml` 和 `deploy/litellm_compat.py`；回调自动处理 DeepSeek Anthropic 普通客户端工具的协议兼容，修改后需重建网关容器加载。由独立 `litellm-db` 保存模型、虚拟 Key、账号累计费用和用量日志；数据库不映射主机端口。升级此网关需先运行 configure 生成缺失的数据库密码和加密盐，再启动新数据库、网关，执行控制层迁移并重建 DSH 镜像。不要只升级控制层代码。禁止清空 LiteLLM 的累计 spend 或只恢复一边数据库：额度重置使用控制层基线与原生累计值相减，原生计数回退时服务会拒绝发放额度。备份和恢复须协调停写、同时包含控制层 PostgreSQL、LiteLLM PostgreSQL 及原 `BETTER_AUTH_SECRET` / `LITELLM_SALT_KEY` / 数据库凭据。

客户端断开或撤权只停止模型结果交付，已接受请求由后台继续读取并结算，最多等待上游 10 分钟；此期间仍可能产生费用。维护停机前应安排已接受模型请求完成，以免平台进程中断时无法取得终结用量。故障期间的缺失用量需与供应商账单核对。

备份 LiteLLM 可使用 `docker compose ... exec -T litellm-db pg_dump -U litellm -Fc litellm`；供应商配置与 Key 在数据库中加密，私有密钥需独立安全保存。连接、流式回复和用量计费均可从「模型网关」测试，测试通过后台的系统身份执行，产生的供应商费用归系统测试，不消耗个人配额；DSH 正常调用前需在个人配额设置预算；暂停 / 预算不足时优先检查账号预算和同步错误。LiteLLM 费用及日志异步入账，短时间并发或正在执行的请求可能超出预算；不要将界面余额解释为精确预扣费。

Skill 制品必须与控制层 PostgreSQL 协调停写并同时备份、恢复，不能仅恢复摘要清单。完整模式备份 `SKILL_ARTIFACT_VOLUME`，源码模式备份 `MOTHERSHIP_SKILL_ARTIFACT_DIR`。迁移 `0013` 将原组织资源转为系统资源并保守收窄授权；`0014` 增加 MCP 加密配置与持久租约；`0015` 为版本增加可空更新说明；`0016` 为新的操作记录保存操作者及目标版本、授权或启停摘要，旧记录保留未知详情；`0017` 增加账号启停状态，既有账号默认启用。旧 MCP 私密配置不会因新增普通/敏感分类自动公开，历史复制仍需检查凭据并重新测试。升级后核查原指定成员资源（默认无授权），旧 MCP 需重新配置；key 冲突及版本兼容见[系统资源](../arch/system-resources.md)。

资源删除不可通过启用或恢复版本撤销。MCP 配置密文在删除事务内清空，未完成的工具沙盒回收保留租约并持续重试。Skill 后台每分钟回收无引用制品，看到 `Skill artifact collection will retry` 时检查制品目录的可写权限和存储状态，修复后由后台重试；不要手工清除仍被存活草稿或历史版本引用的摘要目录。需要恢复删除前内容时，必须协调恢复数据库和对应的制品备份。

备份 PostgreSQL 可使用 `docker compose ... exec -T postgres pg_dump -U mothership -Fc <数据库名>`。Cluster SQLite 和 OpenSandbox SQLite 使用在线一致性备份，或停止写入后连同其 WAL 一起复制；节点 Docker 数据必须先停止节点，再备份整个 Docker 卷和工作区卷。恢复时同时还原数据库、节点 Docker 数据、OpenSandbox SQLite 与原密钥，避免逻辑绑定指向已不存在的容器。

数据节点位置与持久化挂载必须保持一致。更换节点或数据根前，暂停写入并验证文件备份，在维护窗口搬移整个工作台目录；确认新挂载和文件内容后再更新工作台的数据节点配置。

## 私有对象存储

Compose 默认使用 `rustfs/rustfs:1.0.7`，通过 `RUSTFS_IMAGE` 和 `RUSTFS_INIT_IMAGE` 可指定镜像。`rustfs-init` 在存储健康后运行。`./scripts/stack up deps` 显式运行初始化任务，完整模式的控制层等待其成功退出后才启动。已有部署升级时先运行 `./scripts/stack configure` 生成缺失的设置，再启动对应模式。

| 私有 Compose 配置 | 用途 |
| --- | --- |
| `RUSTFS_PORT`、`RUSTFS_CONSOLE_PORT` | 主机回环监听端口，默认 `19000`、`19001` |
| `RUSTFS_DATA_VOLUME`、`RUSTFS_DATA_EXTERNAL_VOLUME` | 默认 `<COMPOSE_PROJECT_NAME>_rustfs`，挂载到 `/data`。开启外部卷时预建卷并保障容器用户 `10001:10001` 可读写 |
| `RUSTFS_ROOT_ACCESS_KEY`、`RUSTFS_ROOT_SECRET_KEY` | 安装时生成的管理员凭据，服务只注入 `rustfs` 和 `rustfs-init` |
| `S3_BUCKET`、`S3_REGION` | 私有应用 bucket 和区域，默认 `mothership`、`us-east-1` |
| `S3_ACCESS_KEY`、`S3_SECRET_KEY` | 单独生成的应用凭据，只能列出配置的 bucket 并在其中读取、写入和删除对象 |

`configure` 为服务端生成 `MOTHERSHIP_S3_ENDPOINT`、`MOTHERSHIP_S3_BUCKET`、`MOTHERSHIP_S3_REGION`、`MOTHERSHIP_S3_ACCESS_KEY`、`MOTHERSHIP_S3_SECRET_KEY` 和 `MOTHERSHIP_S3_FORCE_PATH_STYLE=true`。源码模式访问 `http://127.0.0.1:<RUSTFS_PORT>`，完整模式访问 `http://rustfs:9000`。保持 S3 API 和管理控制台仅供受信服务与运维访问，凭据留在服务端私有配置。Skill 原始制品继续使用 `MOTHERSHIP_SKILL_ARTIFACT_DIR` 或完整模式的 `SKILL_ARTIFACT_VOLUME`。

初始化创建缺失的私有 bucket 和受限账户。已有 bucket 只能无策略或仅包含 `Deny`，任何 `Allow` 都会导致任务失败并保留现有策略。已有应用账户的凭据、归属与授权范围须匹配当前配置，重复初始化不会轮换密钥、改写策略或扩大授权。初始化失败时核对目标卷、bucket 策略和受限账户的访问范围后再重试。

在同一维护窗口停止控制层和其他对象写入方，确保 PostgreSQL 与对象卷处于同一恢复点。导出控制层 PostgreSQL 后停止 RustFS，备份整个 `RUSTFS_DATA_VOLUME`，包含对象、bucket 和账户元数据，同时妥善保管对应的私有配置和凭据。恢复时保持业务停写，配套还原数据库与整个对象卷，保留原 UID/GID、挂载位置、bucket、区域和凭据。先启动存储并通过初始化核对私有策略和受限账户，再校验数据库引用的对象和内容摘要，最后恢复流量。单独恢复数据库或对象卷会使对象引用与字节处于不同恢复点。

开发机可运行以下验收。测试使用独立的 Compose 项目、卷与随机端口，在临时目录生成配置，验证受限账号、64 MiB 制品流、容器重建和停机错误。

```sh
MOTHERSHIP_TEST_RUSTFS_LIVE=1 bun test app/server/__tests__/s3-live.test.ts
```

验证独立测试服务时，设置 `MOTHERSHIP_TEST_S3_ENDPOINT`、`MOTHERSHIP_TEST_S3_BUCKET`、`MOTHERSHIP_TEST_S3_ACCESS_KEY`、`MOTHERSHIP_TEST_S3_SECRET_KEY`，运行 `bun test app/server/__tests__/s3-live.test.ts`。外部模式使用小对象验证私有读写，只访问测试创建的 UUID 键，使用 `us-east-1` 和路径式访问。

## 当前本机体验

知识引擎不属于默认栈；可按[知识库独立部署](knowledge.md)选择启用。迁移 `0018` 增加最小知识库关联、可恢复操作与可选 OIDC 协议状态，不复制上游资料。未配置知识服务不会阻止主平台启动。

账号不进入文档或 Git。入口继续使用 `http://localhost:39225`，工作台 39226，源码 API 39227；依赖使用 Compose，主服务通过 `bun run dev:stack` 运行。当前源码服务的 PID 和日志分别保存在 `deploy/private/dev.pid`、`deploy/private/dev.log`。

资源初始化容器使用主项目 Dockerfile 的 `cluster-init` 目标，将 `sandboxes` 的公开初始化接口打包后运行；内置池与节点的产品默认值属于控制层，不进入独立 Cluster 镜像。

### 企业插件升级与恢复核验

部署插件中心时应用迁移 `0020_plugin_center_domains`、`0021_plugin_artifact_reconciliation`、`0022_plugin_receipt_instance`，按当前源码重建 DSH 镜像并导入工作台节点。保留既有工作台的完整持久化数据，在约定的重启窗口加载新镜像。工作台的原生 profile、包来源链接和 `/data/home/mothership/plugins/` 内的账本与恢复归档属于同一工作台，迁移和备份时一起保留。

在私有 compose.env 中可设置新投稿的容量上限，运行 `./scripts/stack configure` 后随控制层启动生效。值为十进制正整数，下表默认值同时是当前支持的最大值。

| 环境变量 | 默认值 |
| --- | ---: |
| MOTHERSHIP_PLUGIN_COMPRESSED_BYTES | 104857600 |
| MOTHERSHIP_PLUGIN_UNPACKED_BYTES | 268435456 |
| MOTHERSHIP_PLUGIN_FILE_BYTES | 52428800 |
| MOTHERSHIP_PLUGIN_FILES | 5000 |

作者选择项目时可以查看实际限制。Host 每次打包向当前控制层读取配置。降低上限后，已冻结版本的下载、单文件预览与原版本恢复仍按原支持范围读取。已创建但尚未冻结的投稿会在重新检查时应用新上限。

正常构建或复用工作台镜像时，stack 在启动依赖和转入节点前以镜像 ID 运行 `scripts/verify-dsh-image`。实际能力变化时，按 DSH 包 README 的升级流程导出并审核目录后再部署。节点导入固定已验证镜像的运行平台。宿主使用 OCI 索引、节点使用经典配置 ID 时，stack 从归档核对平台清单、配置原始字节的摘要与有序层，导入后再检查节点标签所指内容；标签变化或内容不符会终止部署。

按[私有对象存储](#私有对象存储)的停写步骤恢复 PostgreSQL 和 RustFS 后，选取已发布且对测试组织授权的具体版本，用该组织测试工作台下载制品，核对版本记录的大小和 SHA-256，再恢复流量。验证工作台数据恢复时，在原生「已安装」详情核对企业管理状态、成员开关、当前运行组件和待重启提示。策略取得失败会保留此前决定，显式恢复授权后需由成员手动开启。
