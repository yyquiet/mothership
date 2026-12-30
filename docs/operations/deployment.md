# 生产部署

在一台 Linux 服务器上运行完整的 Mothership。Docker Compose 启动控制台、API、模型网关、数据库和两个沙盒节点。下面假设 HTTPS 反向代理也运行在这台服务器上。控制层运行单实例，MCP 会话保存在进程内。

**控制层可以不使用 Redis，生产环境强烈建议启用。** 启用后，控制层重启时，原工作台页面可凭有效会话自动重连。本文使用的仓库 Compose 方案已将 Redis 设为必需服务。自行部署控制层时可选择内存模式，详见[工作台会话恢复](#workbench-session-redis)。

部署企业包前阅读[控制台扩展的安装与恢复](console-extensions.md)。升级须同时核对 SDK、权限展开、归档和配置密钥，保留可恢复的成套备份。控制台按钮触发的重启默认关闭。确认单实例能由外部监督进程自动拉起后，再按[重启说明](console-extensions.md#restart)启用。

## 权限配置与初始化

首次部署和后续升级时，Compose 的 `migrate` 服务会先运行 `bun run db:migrate`，应用 [app/drizzle/](../../app/drizzle/) 中尚未执行的迁移，再运行 `bun run admin:bootstrap`。两步成功后，控制层才会启动。

**从稳定版 0007 升级**时，先停写并备份数据库、对象存储、部署密钥和旧镜像。按顺序执行 `0008` 至 `0011`，分别增加扩展分作用域配置、更新错误记录结构、增加运行清理状态和文件索引。旧扩展包须按[入口与依赖](console-extensions.md#入口与依赖)重建，切换前检查未索引的文件。需要降级时[成套恢复升级前的备份](console-extensions.md#文件索引升级与控制层降级)。

[0009 迁移](../../app/drizzle/0009_business_error_codes.sql)保留安装配置与调度运行状态，清除旧的 `console_extension.failure` 和 `scheduler_run.reason` 文本。新记录分别使用可空的 `failure` JSONB（`{ code, params? }`）和 `reason_code`。若需查阅旧诊断，请在升级前归档。恢复后核对扩展代次、加载诊断和调度终态，不为补充文案重跑任务。

启动、迁移和管理员初始化失败时，优先记录命令退出码、公开诊断码和失败阶段。启动和运维命令在标准错误输出固定的英文诊断，例如 `[CONFIG_S3_BUCKET_INVALID]` 表示存储桶名称无效。自动化按退出状态和方括号内的码判断，语言环境不影响结果。控制台排障时提供失败项的请求编号，避免复制密钥、Cookie 或原始响应。[本地启动器](../../packages/local-workbench-launcher/README.md)独立发布和验证。

**工作台资源偏好升级（0003_workspace_preferences）** 先备份数据库并停止旧版控制层。仅当 `dsh_resource_preferences` 为空时才自动升级。检测到任何偏好记录时，迁移命令报告 `MIGRATION_BLOCKED` 并回滚，原数据和表结构保留，新版控制层不会启动。重复执行不会清空数据。

遇到该提示时，可用 `SELECT EXISTS (SELECT 1 FROM dsh_resource_preferences);` 核对是否存在旧偏好。旧记录缺少工作台归属，无法自动分配。需要保留旧选择时，继续使用原版本和原数据库。仅在确认允许重置选择、已备份并验证可恢复后，由数据库管理员在维护窗口单独处理旧记录，确认表为空后再重试升级。不要删除表或手动修改迁移历史。升级后所有工作台的已授权资源默认开启。新旧控制层禁止混跑，回退时恢复升级前的数据库和对应控制层版本。

编辑 [roles.yaml](../../packages/authorization/config/roles.yaml) 后重新构建并部署控制层，参见[配置示例](../arch/authorization.md)。迁移、管理员初始化和服务启动都执行可重复的权限同步，使用同一版本的配置。切换版本时停止旧实例，避免不同配置交替同步。

同步在数据库互斥事务内展开通配符并替换映射，保留稳定角色、绑定与资源授权。角色改名保留原键。保留 `platform_admin`、`admin` 和 `member` 三个内置键及其作用域。删除自定义角色或修改作用域前，先处理绑定和未过期的待接受邀请。配置无效时同步回滚，启动中止。按报错修正配置或恢复上次配置后重新部署。收窄角色权限前核对管理员仍能完成分配和恢复操作。

## 1. 准备主机和域名

安装 Git、Docker Engine 和 Docker Compose **2.20.0 或更高版本**。部署账号应能运行 `docker info` 和 `docker compose version`。机器须支持 privileged Linux 容器，内置节点依靠它运行独立的 Docker daemon。首次构建需要联网下载镜像和依赖，宿主机无需安装 Bun。

准备以下两条 DNS 记录和对应的 TLS 证书。将示例域名替换为自己的域名，在外层反向代理配置两个 HTTPS 入口。

| 域名 | 转发目标 | 用途 |
| --- | --- | --- |
| `console.example.com` | `http://127.0.0.1:5173` | 控制台和 API |
| `*.workbench.example.com` | `http://127.0.0.1:3001` | 每个成员工作台的独立地址 |

两个入口都保留原始 `Host`、支持 WebSocket Upgrade，并覆盖客户端传入的转发 IP 头。工作台入口关闭响应缓冲，控制台入口允许至少 256 MiB 的请求体。数据库、节点和管理端口保持回环监听。沙盒也需要能解析控制台域名并通过 HTTPS 访问它，才能获取企业资源和调用模型。

### 登录限流与外层代理

内置 Nginx 将 `$remote_addr` 写入 `X-Forwarded-For` 和 `X-Real-IP`。前面还有 HTTPS 代理时，这个地址默认是上一跳，多个用户可能共用登录限额。保持控制台和 API 端口仅对受控网络开放。

如果外层代理能可靠识别客户端，请让它用实际客户端地址**覆盖**传入的 `X-Real-IP`。在 `web` 容器中将以下配置只读挂载到 `/etc/nginx/conf.d/real-ip.conf`，将示例地址替换为容器实际看到的、仅属于可信代理的来源地址。

```nginx
set_real_ip_from 192.0.2.10;
real_ip_header X-Real-IP;
```

不要信任所有地址。如果容器看到的是共享网关，需先确保只有可信代理能通过该入口访问。重新加载后从两个不同客户端验证来源地址和限流相互独立。详见 [Nginx 真实地址模块](https://nginx.org/en/docs/http/ngx_http_realip_module.html)。

## 2. 生成生产配置

```sh
git clone https://github.com/yyquiet/mothership.git
cd mothership
# 如果已选定上线版本，在这里切换到对应的 tag 或 commit
./scripts/stack init
```

<a id="dsh-version"></a>

### 部署选择 DSH 版本

整个部署使用同一个 DSH 版本。当前正式支持 `0.2.2-rc.5`。新装执行上面的 `init` 即可使用发布默认值。如果需要显式指定，首次初始化改用 `DSH_VERSION=0.2.2-rc.5 ./scripts/stack init`，也可以在首次启动前向配置文件加入 `DSH_VERSION='0.2.2-rc.5'`。使用准确版本号，避免重复定义。`DSH_IMAGE` 仍然指定底座镜像来源。

- `init` 在 `STACK_ENV` 旁创建 `.dsh-new` 后缀的标记。首次 `./scripts/stack up all` 或 `up deps` 核验后，将版本写入 `${STACK_ENV}.dsh-version`，默认路径为 `deploy/private/compose.env.dsh-version`。请和配置文件一起备份、恢复。后续升级 Mothership 优先使用该记录，默认值变化不会切换已有部署。
- 老部署缺少记录时，先保留原 `DSH_IMAGE` 和原部署配置。脚本在构建前离线读取原镜像里安装的 DSH 版本。镜像缺失或识别失败出现 `STACK_DSH_UNKNOWN` 时，恢复原可信镜像或原备份记录，再执行启动命令。不要重做初始化或手工创建新装标记。
- 版本已撤下时会出现 `STACK_DSH_UNSUPPORTED`。环境、显式配置和记录不一致时会出现 `STACK_DSH_VERSION_CONFLICT`。保留现有服务，选择仍支持该版本的 Mothership 发布，或恢复一致的配置。不能通过改记录进行跨版本升级。
- `STACK_DSH_VERIFY_FAILED` 表示真实底座未通过探针。检查本机镜像和所选版本，必要时使用 `DSH_BUILD=true ./scripts/stack up all` 重建同版本底座。`STACK_DSH_SERVER_MISMATCH` 表示服务镜像与当前目标、依赖锁、能力清单或模板不一致。`CONFIG_DSH_TARGET_MISMATCH` 表示启动配置、运行包或本地发行版本不一致。重新取得同一版本的整套制品后复验。首次升级须重建控制层或导入带有生成清单及其摘要的配套镜像。用 `scripts/verify-dsh-image BASE_IMAGE SERVER_IMAGE` 在切换前复核两个候选镜像。两者需使用相同的 Linux 架构；本地成员设备不受此限制。
- `STACK_BUILD=false` 仍校验预构建镜像。`scripts/stack build-dsh-release` 与启动使用同一选版规则，单独构建不会写部署记录。请通过部署脚本执行启动，直接运行 Compose 会绕过选版预检。离线设备恢复时若 DSH 版本不匹配，控制层拒绝其就绪心跳。请使用该控制台提供的本地启动器，保留原绑定和工作目录。

本流程不迁移已有工作台，不改写已导出的应用。保留同版运行包的手动更新和失败恢复。新增或撤下可选版本见[开发手册](../developer/adding-a-dsh-version.md)。

### 配置控制台与工作台

编辑 `deploy/private/compose.env`，更新已有键，补上缺少的键。管理员密码 `ADMIN_PASSWORD` 已随机生成，保管好它和文件中的服务密钥。

```dotenv
ADMIN_EMAIL='admin@example.com'
MOTHERSHIP_URL='https://console.example.com'
MOTHERSHIP_RESOURCE_ORIGIN='https://console.example.com'
MOTHERSHIP_INTERNAL_HTTP='false'
MOTHERSHIP_INTERNAL_HTTP_ORIGINS=''
WORKBENCH_DOMAIN='workbench.example.com'
WORKBENCH_PUBLIC_PORT='443'
WORKBENCH_PORT='3001'
APP_BIND='127.0.0.1'
SANDBOX_VERIFIED_PERSISTENCE='false'
```

`WORKBENCH_DOMAIN` 填基础域名，不带 `*.`。浏览器访问 443，反向代理转到本机 3001。以后修改这份私有文件，再运行 `./scripts/stack configure` 生成应用和节点配置。直接改生成的 `deploy/app.env` 会在下次配置时被覆盖。

<a id="internal-http"></a>
### 受信内网的 HTTP 例外

生产环境推荐 HTTPS。内网暂时没有 TLS 时，先限制网络访问范围，再把 `MOTHERSHIP_INTERNAL_HTTP` 设为 `true` 并在 `MOTHERSHIP_INTERNAL_HTTP_ORIGINS` 中用逗号列出允许的 HTTP 来源。HTTP 本身不加密，链路上的第三方可能读取或篡改会话、令牌和下载内容。示例仅适用于受控网络。

```dotenv
MOTHERSHIP_URL='http://100.64.0.10:5173'
WORKBENCH_DOMAIN='wb.internal'
WORKBENCH_PUBLIC_PORT='3001'
MOTHERSHIP_RESOURCE_ORIGIN='http://host.docker.internal:3000'
MOTHERSHIP_INTERNAL_HTTP='true'
MOTHERSHIP_INTERNAL_HTTP_ORIGINS='http://100.64.0.10:5173,http://*.wb.internal:3001,http://host.docker.internal:3000'
```

| 规则 | 匹配范围 |
| --- | --- |
| `http://100.64.0.10:5173` | 单个 IP 和端口，省略端口时只匹配 80 |
| `http://100.64.0.10:*` | 同一台主机的所有端口，域名也可用 |
| `http://*.wb.internal:3001` | 仅一级子域和指定端口，基础域名及多级子域不匹配 |
| `http://*.wb.internal:*` | 一级子域的所有端口 |
| `*` | 只能单独使用，允许所有已配置的 HTTP 地址，启用时输出警告 |

升级工作台交接协议时，同时发布控制台前端和网关，重启所有旧网关实例以清空旧票据和内存会话。用户刷新控制台后重新打开工作台，已有工作台数据不受影响。旧版带片段的链接一律失效。若链接已经外发，升级前先在原浏览器退出签发链接的账号，撤销原登录。已启用[工作台会话恢复](#workbench-session-redis)的部署会保留有效会话，重启网关无法替代撤销登录。

浏览器访问控制台的源须与配置的公开地址一致。反向代理应保留工作台 `Host`、`Origin`、Cookie 和 `/_handoff` 的 POST 正文，不记录请求正文、Cookie 或 `connect` 响应，不缓存交接页。若配置了 CSP 的 `form-action`，须允许配置的工作台源及启用直连时的回环目标。优先使用 HTTPS，明文 HTTP 无法防止传输中的凭证被截取。

通配域名的固定部分至少两段。不接受 CIDR、局部 IP 通配、用户信息、业务路径、查询串或片段。具体入口仍填写实际地址。工作台需要泛域名解析，HTTP 时须覆盖动态一级子域和对外端口。本地工作台的中转入口与云端工作台的协议、WebSocket 和安全 Cookie 跟随控制台。浏览器本地开发保留 `localhost`、`127.0.0.1`、`[::1]`、`.local` 例外，默认的 `*.localhost` 工作台可直接使用。

主栈初始化只列出默认的沙盒回连地址。单独配置 HTTP 运行包地址时也要登记。规则不改变网络监听、代理、请求来源校验或资源授权。数据库、Cluster、WeKnora 服务 API 等内部连接单独配置。[WeKnora 单点登录示例](knowledge.md#internal-http)

**升级**前备份私有配置。运行 `./scripts/stack configure` 会清除旧的 `WORKBENCH_HTTP`。缺少列表时，脚本从已有 HTTP 回连和下载地址生成规则，旧工作台已开启 HTTP 且控制台使用 HTTP 时还会迁移控制台与工作台地址。检查列表并显式添加所需的浏览器集成地址。直接运行服务的部署应自行补齐列表，未定义列表时仅沙盒回连和下载延续旧开关行为，显式空列表关闭该兼容行为。原来两端协议不同的部署须统一协议、证书及代理端口。回退到旧版本时恢复备份并用旧脚本重新生成配置。

## 3. 启动依赖，验证工作台存储

```sh
./scripts/stack configure
./scripts/stack up deps
./scripts/stack verify-persistence
```

启动脚本把 DSH 镜像导入工作台节点，把 MCP runner 镜像导入工具节点。验证脚本在内置工作台节点上，用两个独立容器读写同一份数据。看到下面这行，才把私有配置中的 `SANDBOX_VERIFIED_PERSISTENCE` 改为 `'true'`。

```text
Verified UID 1000 persistence across two containers on the local Compose node.
```

如果验证失败，保留 `'false'`，用 `./scripts/stack status deps` 和 `./scripts/stack logs deps` 检查节点，修复后重新验证。关闭此开关时，服务端会拒绝分配新工作台。

## 4. 启动平台并检查入口

```sh
./scripts/stack configure
./scripts/stack up all
./scripts/stack status all
curl -fsS http://127.0.0.1:5173/health
curl -fsS https://console.example.com/health
```

第二条健康检查命令使用你的真实域名。`mothership` 和 `web` 应显示 `healthy`。一次性任务 `migrate`、`cluster-init`、`rustfs-init` 显示 `Exited (0)` 表示成功。若本机检查成功、域名检查失败，先查 DNS、证书和反向代理。

系统发布版本在根目录 `package.json` 的 `version` 字段维护。`./scripts/stack up all` 构建时将发布版本和 `git rev-parse HEAD` 得到的完整提交号分别写入服务端镜像的 `MOTHERSHIP_VERSION` 和 `MOTHERSHIP_GIT_REVISION`。直接构建服务端镜像时可以通过同名 `--build-arg` 传入。未提供环境变量时，服务端从 `package.json` 读取发布版本，Git 提交号返回 `null`。

`GET /health` 返回 `status`、发布版本 `version` 和完整提交号 `gitRevision`。登录后打开右上角账号菜单，可在底部看到 `1.0.0(7eb5924)` 这样的版本号。没有提交号时，界面只显示发布版本。

## 5. 用成员账号验收

1. 在控制台用配置的管理员账号登录，创建组织并邀请一位成员。邀请链接手工分享。
2. 在「系统管理 → 模型网关」接入真实模型，测试通过后启用并授权给该组织。
3. 给测试成员设置非零账号预算。初始模型目录为空，默认预算为 0。
4. 分配成员工作台，用成员账号打开 DSH 并完成一次模型对话。这样可以一起验证工作台域名、WebSocket、沙盒回连和模型授权。

## 停止、升级与备份

查看运行日志用 `./scripts/stack logs all`。停服用 `./scripts/stack stop all`，保留具名卷。升级时安排维护窗口，停止新写入，等待已接受的模型请求完成（最多 10 分钟），再做一致性备份。

| 备份对象 | 恢复要求 |
| --- | --- |
| 控制层 PostgreSQL、LiteLLM PostgreSQL 和私有配置 | 在同一停写窗口导出两库，保留原数据库凭据、`BETTER_AUTH_SECRET`、`LITELLM_SALT_KEY` 和 Cluster 加密密钥。额度依赖 LiteLLM 累计用量。 |
| RustFS 对象卷和 Skill 制品卷 | 与控制层数据库取同一恢复点。Skill 备份整个制品卷，RustFS 按下文恢复。 |
| Cluster SQLite、两个节点的 Docker、OpenSandbox SQLite 和数据根目录 | SQLite 用在线一致性备份，或停写后连同 WAL 复制。先停止节点，再复制整个 Docker 卷及数据卷。工作台备份整个 `workspaces/<id>/`，恢复时保持原节点和挂载位置。 |

备份后切换到目标版本，保留原卷名和密钥。按第 3、4 步准备匹配的镜像、复验持久化并执行迁移，最后用测试成员验收。同机部署第二套环境时，项目名、全部具名卷和端口都要独立。[工作台目录与持久化边界](../arch/workspace-storage.md)

<a id="workbench-session-redis"></a>

### 工作台会话恢复

仓库 Compose 使用独立的 `workbench-redis` 服务，开启 AOF 并使用持久卷。**旧部署升级前**先备份私有配置，执行 `./scripts/stack configure`，补齐随机生成的 `WORKBENCH_REDIS_PASSWORD` 和回环端口 `WORKBENCH_REDIS_PORT`（默认 16379）。缺少密码时 Compose 拒绝启动。不要公开 Redis 端口或与知识库共用凭据。保持 `BETTER_AUTH_SECRET`、工作台域名和 Redis 数据卷稳定。首次升级无法迁移旧进程内会话，已打开页面需重新连接一次。

自行部署控制层时，可选择以下两种方式。

- **Redis 模式（生产环境强烈推荐）**。设置 `MOTHERSHIP_WORKBENCH_REDIS_URL`，指向独立 Redis 7 服务，支持 `redis://` 和 `rediss://`。跨主机优先使用 TLS。连接账号需能读写工作台会话键并执行 Lua 脚本。
- **内存模式（无需 Redis）**。不设置 `MOTHERSHIP_WORKBENCH_REDIS_URL` 或将其留空即可。控制层重启后，用户需重新连接工作台。从 Redis 模式回退到内存模式或旧版时也需重新连接。

启用 Redis 后，按以下说明检查会话恢复和故障处理。

- 云端及本地中转的已建立会话最多 2048 个，固定 12 小时到期。发布仍会断开 WebSocket。服务恢复后，原页面可在 180 秒重试窗口内自动重连。窗口超时后切换到其他标签页再切回，工作台会重新尝试 180 秒。此操作不会延长会话有效期。原登录被撤销或会话已过期时，返回控制台重新授权。本机直连、正在交接的页面和临时上传证明需重新发起。
- Redis 暂时不可用时，已在本进程缓存的会话仍检查原登录和资源归属。新会话写入失败或重启后读取失败会返回 503，连接检查使用 `WORKBENCH_LOOKUP_FAILED`。检查服务健康、密码、磁盘和时钟，恢复后重试。撤销访问应撤销原登录，清理 Redis 不会清除进程内缓存。
- 验收时在测试环境打开工作台，仅重启控制层，确认原标签页恢复、刷新仍可访问，退出原账号后访问被拒绝。无需为会话恢复重建沙盒或模型网关。模型推理仍经控制层转发，停机时新请求可能失败，关闭等待上限为 30 秒，容器也可能提前结束进程。长任务应避开发布窗口，重试前核对已有输出和外部操作。

### 节点重启后恢复工作台

1. 工作台和工具节点统一升级到 `ghcr.io/yyquiet/opensandbox-server:v0.3.1`，保留各自的 Docker、OpenSandbox 和数据卷。两个内置节点默认使用该版本，可在 `deploy/private/compose.env` 用 `OPENSANDBOX_SERVER_IMAGE` 一起覆盖。远程节点需分别升级。工具节点只更新镜像，不参与工作台恢复。
2. 同步部署本仓库的 Cluster、控制层和控制台，按正常部署流程同步角色权限。默认系统管理员已有权限。自定义平台角色需要 `pool.read`、`node.read`、`node.recover`。生产主机无需安装 Bun。
3. 进入「工作台资源」首页，打开「恢复实例」。系统扫描所有组织的工作台池和节点，对健康状态未知或异常的直连节点重新检查一次。停用节点会跳过，暂停新分配的节点仍可恢复已有实例。列表默认全选。可按池、节点或成员取消勾选，确认后请保留页面，直至所有项目完成。离线或版本不兼容的节点会提示检查不完整，处理后重新打开弹窗。
4. 只会启动租期有效、原绑定匹配、成员仍可使用的已退出容器。手动停止或保留的工作台、已过期、已删除、暂停及正在变更的实例不会自动分配新容器。恢复不会延长租期，也不能恢复退出前的内存或进程状态。
5. 每项启动后最多等待 30 秒检查 DSH 就绪状态。遇到短暂网络故障或网关超时，只自动重试就绪查询。权限或绑定失效时立即结束该项。可选择「仅重试失败项」。已运行的实例只检查连接。持续未就绪时检查云端 DSH 运行包和下载地址，避免反复重启工作台。

### 切换到组件 API v1

本次切换移除了旧路径和旧 JSON 格式。控制层、控制台、Nginx 配置、本地启动器及受管 DSH 扩展需要同时升级。控制台域将 `/api/v1/local-workbenches/control` 与 `/api/v1/local-workbenches/data/…` 的 WebSocket 升级交给工作台网关，其余设备 HTTP 和 `/api/v1/runtime/…` 交给控制层。工作台域的 `/api/v1/workbench/…` 由网关在 DSH 原生代理之前处理。

更新后刷新旧页面，重建仍使用旧扩展的测试工作台。验收时检查控制台登录、资源列表、设备重连、清单刷新和工作台重启。回滚时成组恢复上述组件。本次 API 调整不新增数据库迁移。

普通业务请求可用响应头 `X-Request-Id` 查询进程日志。日志按请求记录路径模板、方法、状态、耗时和错误码，重试会产生新 ID。进程环境变量 `MOTHERSHIP_API_LOG=0` 可关闭该日志。

### 发布云端 DSH 运行包

**首次切换**沿用 `mothership-dsh:cloud-base-1` 标签和 v1 路径，旧扩展包与旧底座无法继续使用。在维护窗口备份工作台目录，另行导出容器可写层内的文件与工具。完整 Compose 部署执行 `DSH_BUILD=true ./scripts/stack up all`，使用预构建镜像时先加载新底座。镜像验证会启动真实 Bootstrap，检查无运行包时仍能诊断。核对远程节点也已拿到新镜像。管理员在「成员工作台」重启运行中的工作台，已停止的下次启动即可。此操作更换容器，保留工作台 ID 和原节点的持久化 `/data`。**不要点「移除」**，它会清理工作台数据。

**日常更新**执行 `./scripts/stack up all` 发布控制层内置的当前运行包。Relay、DSH 启停逻辑、受管扩展都随包交付。工作台通过 `MOTHERSHIP_DSH_RELEASE_ORIGIN` 下载，未设置时使用 `MOTHERSHIP_RESOURCE_ORIGIN`。反向代理须透传 `/downloads/cloud-dsh/` 的 Authorization 头及原始归档字节，禁止缓存或记录凭据。节点与控制层的时钟偏差应小于 60 秒。升级原生 DSH、Node.js、系统、Bootstrap 或安装器仍需更换底座。

成员在「我的工作台」或 DSH 用户菜单核对版本并确认。准备期间工作台可用，切换会短暂断连并可能中断任务，原容器、文件和工具保留。提交后断连可在控制台查看结果。准备失败先核查下载地址、时钟、实例权限和制品完整性。启动失败会在本地恢复原版本一次。首装失败或回退失败时，修复原因后从「我的工作台」重新检查并启动。底座不匹配时核对镜像与原生 DSH 版本。

### 私有对象存储

默认由 Compose 创建 RustFS 卷，`rustfs-init` 创建私有 bucket 和受限应用账号。若使用外部卷，提前创建 `RUSTFS_DATA_VOLUME`，设置 `RUSTFS_DATA_EXTERNAL_VOLUME='true'`，保证容器用户 `10001:10001` 可读写。初始化报错时核对目标卷、bucket 策略和已有账号权限；已有 bucket 仅接受无策略或只含 `Deny` 的策略。

备份时停止控制层和其他对象写入方，导出控制层数据库，停止 RustFS，再复制整个对象卷（含账户和 bucket 元数据）。恢复时一起还原数据库、对象卷和私有凭据，保留 UID/GID、挂载点、bucket 和区域。启动存储并通过初始化检查后，用测试工作台下载一个已授权插件版本，核对大小与 SHA-256，再恢复流量。

### 应用导出运维

先按现有升级流程应用 `0012_app_exports.sql` 并更新控制层，再更新云端工作台运行包和本地启动器及其运行包。旧工作台仍可使用原有功能，升级后才有导出入口。管理插件和纯外观插件按整代升级与回退，避免混装。控制层镜像内的独立模板须与工作台发布版本匹配。回退前先等生成任务结束，保留新表及私有对象，旧控制层不会执行导出巡检。

- 导出依赖私有对象存储。未配置时无法生成新包。单次至多 50 个业务 Bundle，成品上限 500 MiB，单插件仍受部署限制。反向代理须允许 128 MiB 分段，合并期间存储可能同时保留分段及整包。每个账号跨组织共用 2 GiB，包含上传预留和未过期成品。
- 任务期限为 10 分钟。确认时由工作台主动领取，领取窗口为 60 秒。网络故障导致任务停留在「生成中」时，进入「插件 → 导出应用 → 最近导出」取消后点击「重试」。控制层重启丢失登录证明、实例更换或超时后，未完成任务会中止。失败记录可直接重试，重新生成会从头打包。已就绪包可在原有效期内重新登录下载。
- 下载名、解压目录和默认 Compose 项目名共享 16 位十六进制内容摘要，避免同版中文应用共用数据卷。内容变化会创建新的默认项目名。请保留原卷，按需迁移业务数据。多个应用并行运行还需分配不同宿主端口。
- 成品就绪 24 小时后停止新下载。控制层每 5 分钟检查超时任务、过期制品及遗留分段，遇到活跃下载或删除失败会延后清理。不要手动清空 `app-exports/` 前缀。恢复备份时一并恢复任务表及私有对象，恢复不会延长下载期限。
- 目标机支持 Linux ARM64 和 x86_64。首次部署需访问 npm。Compose 方式使用 Node 官方基础镜像，原生脚本使用 Node.js 24.24.0。运行模板固定 DSH 0.2.2-rc.5 和 pnpm 11.28.5。目标端单独配置模型、密钥和其他外部服务，妥善保管私有启动链接。详见[随包说明](../../packages/dsh-integration/image/standalone/README.md)。

## 按需启用

- **知识库**使用独立部署的 WeKnora，主平台可先上线。[知识库部署](knowledge.md)
- **预构建镜像**须先在宿主机 pull 或 load。默认仅在宿主机没有选定 DSH 镜像时构建。可通过 `DSH_BUILD=true` 显式构建，自定义镜像也使用同一云端构建目标。对 `./scripts/stack up` 设置 `DSH_BUILD=false` 或 `MCP_RUNNER_BUILD=false` 可要求对应镜像预先就绪。全部镜像就绪后可用 `STACK_BUILD=false ./scripts/stack up all`，脚本仍会验证 DSH 并将镜像导入节点。[DSH 镜像说明](../../packages/dsh-integration/README.md)

<details>
<summary>使用远程节点、外部卷或自定义插件上限</summary>

- **远程工作台节点**要单独验证持久卷、容器重建和删除回执后再开放调度。数据根和 `workspaces/` 必须是真实目录，属主为 root:root，权限为 0755。核对节点服务挂载命名空间的 `/proc/self/mountinfo`，数据根下有子挂载时清理助手会拒绝确认删除。
- **使用外部卷**时先建好对应的卷。基础卷使用 `EXTERNAL_VOLUMES`，LiteLLM 数据库、Skill 制品和 RustFS 分别使用 `LITELLM_DB_EXTERNAL_VOLUME`、`SKILL_ARTIFACT_EXTERNAL_VOLUME` 和 `RUSTFS_DATA_EXTERNAL_VOLUME`。卷名可在私有配置中指定。[配置示例](../../deploy/.env.example)
- **限制插件投稿和控制台上传大小**时在私有配置调整下列十进制正整数并重新生成配置。默认上限分别为压缩包 100 MiB（`MOTHERSHIP_PLUGIN_COMPRESSED_BYTES`）、解包 256 MiB（`MOTHERSHIP_PLUGIN_UNPACKED_BYTES`）、单文件 50 MiB（`MOTHERSHIP_PLUGIN_FILE_BYTES`）及 5000 个文件（`MOTHERSHIP_PLUGIN_FILES`）。这些默认值也是允许配置的最大值。

</details>

### 本地原生工作台接入

仅在需要让成员用自己的电脑运行 DSH 时准备启动器。在独立发布目录使用 Node 24.24.0，将下面的 `RELEASE_ID` 替换为本次发行标识。

网关和本地运行包都升级后，本地 HTTP 响应才会按消费速度发送。每个通道最多预发 4 MiB，网关每读走至少 2 MiB 就按实际读取量补充额度。任一端仍为旧版时沿用原协议，权限复核或浏览器读取较慢时，大型插件脚本仍可能中断。请在发布后让成员执行「更新并重启」，单独重启 DSH 不会切换运行包。

要支持远程更新，在受信任的构建机上准备专用的 Ed25519 PEM 私钥。第一次可用下面命令在仓库外生成，已有密钥时直接复用。私钥只供构建使用，保存在受限目录，不放入制品、控制层或工作台。每次发布递增序号，包括用旧代码重新发布。省略这两个环境变量会构建不支持远程更新的启动器。

```sh
key_dir=$(mktemp -d "$HOME/mothership-signing.XXXXXXXX")
openssl genpkey -algorithm ED25519 -out "$key_dir/local-runtime.pem"
export MOTHERSHIP_LOCAL_RUNTIME_SIGNING_KEY_FILE="$key_dir/local-runtime.pem"
export MOTHERSHIP_LOCAL_RUNTIME_SEQUENCE=1
```

**启动器版本与发行编号**。每次发布本地制品都要传入新的 `RELEASE_ID`，对应清单的 `releaseId`。同一编号的文件可能已缓存，不可覆盖。仅更新菜单或仅通过「更新并重启」就能交付全部本地改动时，保持启动器版本不变。只要有一项改动需要原机更新固定启动器，就递增 `packages/local-workbench-launcher/package.json` 的语义化版本，同步锁文件中的本包版本。构建生成的 `launcherVersion` 用于升级提醒，独立于发行编号和运行包签名序号。

先设置 `APP_IMAGE` 为本次候选控制层的本机镜像引用。用下列命令从同一镜像导出 `plugin-image-catalog.json` 和 `dsh-target.json`，该过程不会启动容器。若在另一台机器打包，完整复制导出目录，并让 `DSH_BUILD_CATALOG` 指向复制后的清单。构建和签名都要保留这一环境变量。缺失文件、版本或摘要不匹配时停止发行，不会根据打包机架构重新生成清单。

本地运行包在 `injection.json` 和发行清单中记录控制层清单摘要，供发布和回滚时核对。控制层启动时仍检查本地发行的 DSH 版本，清单摘要差异不会阻止启动。同版本的不同发行混用可能导致工作台自检与控制层审核结果不同。首次升级须重新构建受管目录并重新签名，旧运行包更新后才会使用新的插件自检规则。固定启动器无需重装。

```sh
bun install --frozen-lockfile
npm ci --prefix packages/local-workbench-launcher
release_stage=$(mktemp -d)
scripts/export-dsh-catalog "${APP_IMAGE:?}" "$release_stage/server"
export DSH_BUILD_CATALOG="$release_stage/server/plugin-image-catalog.json"
node packages/dsh-integration/image/build/local.mjs "$release_stage/managed" packages/local-workbench-launcher/node_modules
node packages/local-workbench-launcher/src/install/build-release.mjs "$release_stage/downloads" RELEASE_ID "$release_stage/managed"
```

在独立环境验证配对和打开工作台后，通过 Compose 覆盖文件把 `downloads/` 只读挂载到 `mothership` 容器，并为该服务设置 `MOTHERSHIP_LOCAL_WORKBENCH_RELEASE_DIR` 指向容器内的绝对路径。每次发布使用新标识，保留旧的 `releases/<发行标识>/` 和清单，供正在安装的设备继续下载。

发布时重新加载控制层，使其读取 `v1/release.json`，并确保代理原样传输 `releases/<发行标识>/runtime.json.gz`。首次安装或更换底座时需要信任安装脚本和启动器的传输渠道，建议使用 HTTPS。设备固定安装包内的公钥，后续运行包由设备独立验签。

**工作台管理脚本**。从启动器 1.2.0 开始，随 `v1/release.json` 一起发布 `v1/manage.cmd`、`v1/manage.sh` 和 `v1/manage.mjs`，原有两份 bootstrap 文件继续保留。控制台和发行清单均支持管理脚本时显示下载按钮，原命令收在「手动执行命令」中。旧清单继续显示原命令。用户从可信控制台下载，每个工作台保留一个文件。

- 首次绑定或换机时，文件包含一次性配对码，请勿转发。15 分钟内在目标电脑打开，确认项目目录。按回车可选用用户主目录下的 `Mothership/<工作台名>`，确认后才创建。同名目录已存在时建议带数字后缀的新目录。也可直接输入已有文件夹的完整路径。重新下载同一文件不会续期，重新生成会使旧码失效。已绑定后可继续用原文件，也可以从「管理」补下载不含配对码的版本。
- 管理脚本使用下载时的控制台语言。要切换语言，在控制台选择语言后重新下载即可。旧脚本仍沿用终端语言，已绑定的工作台无需重新配对。
- Windows 双击 `.cmd`。macOS 在具备执行权限且系统允许时双击 `.command`。macOS 和 Linux 也可在终端输入 `sh` 和一个空格，拖入下载的文件后回车。若公司策略限制脚本，请在策略允许时选择「手动执行命令」，或联系管理员。
- 打开时最多用 5 秒检查菜单并下载更新。首次安装 Node、准备启动器与依赖另计。菜单按可信平台分发，校验长度与摘要，不单独验签。请确保部署和传输链路可信，摘要无法防止清单与文件同时被替换。DSH 运行包继续使用原有签名机制。
- 先联网成功打开一次并启动工作台，之后菜单可从本机缓存加载。断网时仍可查看状态、启停、用本机版本重启和切换登录启动。启动本地进程后需等待网络恢复才能上线。若缺少本机安装记录或缓存，请用原系统账号和原数据目录联网打开。修改了平台地址或入口依赖的 Node 版本时请重新下载。
- 同一账号下的多个工作台可复用安装包。若自定义启动器数据目录（`MOTHERSHIP_LOCAL_WORKBENCH_ROOT`），请选择支持硬链接的本地文件系统，以便安全创建进程锁。项目目录不受此限制。若同一发行编号对应不同包或安装自检失败，请管理员使用新的发行编号发布完整制品，再联网打开脚本。不要直接清理其他工作台可能还在使用的安装目录。
- **已有设备首次接入**时，在原电脑打开管理脚本，保存工作后选择「3. 重启并更新」。也可先停止旧启动器，再执行「我的工作台」提供的恢复命令。更换签名密钥、Bootstrap 协议、Node、原生 DSH 或锁定的依赖版本时也需要这一步。关机或启动器离线时，控制台无法远程唤醒。
- **日常发布**后，在线成员可在「我的工作台」或 DSH 用户菜单确认「更新并重启」。切换会中断正在运行的任务，请先保存工作。运行包包含中继、DSH 启停与配置装配、受管插件。工作台登记、项目和会话目录保持不变。兼容底座上执行恢复命令仍沿用该工作台已选版本。
- **更新失败**时，下载或验签失败不停止原进程。候选启动失败时自动尝试恢复上个版本，控制台可查看结果。设备在线但 DSH 不可用时，在「我的工作台」选择「重新检查并启动」。需要全量回退时，用更高序号重新签发已验证代码，设备会拒绝降级或复用同一序号替换内容。

**登录时启动**。从启动器 1.1.0 开始，首次配对成功或旧设备首次用新版恢复成功后，在原电脑终端询问一次。回车同意，输入 `n` 关闭。无交互终端或未作答时保留原设置。登录时直接运行本机已安装的启动器，网络或 VPN 稍后就绪也能重连，无需每次下载脚本。Windows 使用当前用户的计划任务，macOS 使用 LaunchAgent，Linux 要求可用的 systemd 用户服务，不主动开启 linger。Linux 启动项通过 `/usr/bin/env` 运行 Node.js，Node.js 可执行文件路径包含 `=` 时无法启用，手动启动仍可使用。

在原电脑用原系统账号打开脚本，选择「4. 登录时启动」。也可以从「我的工作台 → 管理」复制登录启动命令。该命令需要联网获取引导脚本。每执行一次就反转一次系统设置，终端会显示结果，当前工作台的运行状态不变。手动停止也不会关闭下次登录时的启动。结果不明确时，先检查系统启动项，避免重复执行。遇到权限限制或用户服务不可用，仍可使用「原机恢复」。卸载或换机前，先在旧电脑关闭已开启的登录启动项。平台撤销绑定后不会远程清理旧电脑的系统设置。

控制台仅在发布清单支持该命令时显示入口。新版固定启动器的提醒仅对在线且版本可比较的设备生效，点击后显示升级步骤。升级前保存工作，按提示在原电脑执行，已离线的设备可直接执行「原机恢复」。原有配对仍有效时无需重新绑定。手动恢复会刷新已启用启动项的路径，系统中已禁用的项保持关闭。

**Windows 启动器 1.1.0 排障**。如果首次选择开启后提示无法确认结果，随后执行切换命令又提示无法读取设置，计划任务可能已启用。请先在原电脑的「任务计划程序库」核对当前账号下对应的 `mothership-workbench-` 任务及登录触发器，避免反复切换。1.1.1 修复了系统返回短用户名时的归属校验及中文终端提问乱码。按上述步骤升级固定启动器即可保留已有设置，无需删除任务或重新绑定。

**本机启动超时**。先升级控制层，普通远程重启的回执有效期从 60 秒延长到 180 秒。发布新发行编号后，已安装设备在原电脑停止旧启动器并执行恢复命令。如果仍选用旧运行包，在「我的工作台」确认「更新并重启」。保持同一签名密钥和兼容底座时无需重新配对。两端升级后，每次等待 DSH 就绪最多 60 秒，超时清理后自动重试一次。仍失败时在设备卡片选择「重新检查并启动」，无签名设备选择「重启 DSH」。

**收集本地启动日志**。设备已配对、运行包启动失败时，先按终端提示重试。若仍失败，只需将提示末尾的 `.log` 文件发给管理员。Windows 默认目录为 `%LOCALAPPDATA%\Mothership\LocalWorkbenches\Logs`，设置过 `MOTHERSHIP_LOCAL_WORKBENCH_ROOT` 时用该目录下的 `Logs`。按同一启动器数据目录保留最近 10 份，文件名和日志时间均为 UTC。日志仅保存在本机，重启成功不会清除旧记录。无法写入日志时不会显示文件路径。安装下载、配对失败及已经就绪后的运行错误不在这份报告的范围内。

日志记录系统、版本、启动结果、每次尝试的准备、等待监听、本机鉴权、扩展检查及资源同步耗时，退出码或信号，以及从启动阶段标准错误提取的错误类型、常见系统码和堆栈位置。超时终止时可能没有标准错误输出。只升级固定启动器时，旧运行包可能仅有外层信息。需要完整阶段记录时也要升级运行包。原生 DSH 自身的 `home/logs`、设备凭据目录和配对命令可能包含敏感信息，请勿整包转发。

控制层重启会清空内存中的本地运行凭证。新版启动器在控制连接恢复后立即申请新凭证，模型和企业插件在下一轮同步或查询时恢复。此修复随固定启动器发布，仅执行「更新并重启」不会替换启动器。发布新发行标识后，已安装设备需在原电脑保存工作、停止旧启动器，再执行「我的工作台」提供的恢复命令，无需重新配对。

Windows 引导脚本仅在需要时更新本地安装目录的访问权限（DACL），不修改审计规则。请用原绑定账号执行启停命令，无需授予 `SeSecurityPrivilege`。如果旧脚本在 `Set-Acl` 处报错，发布新版 `v1/bootstrap.ps1` 后重新执行控制台命令即可，无需重新绑定。

本地工作台统一在网页中选择工作区目录。即使从手机或另一台电脑访问，浏览和新建目录也发生在运行 DSH 的电脑上，范围由启动器运行账号的文件系统权限决定。旧版启动器仍可能在原机弹出系统窗口，按上面的首次接入步骤升级。

在运行 DSH 的电脑上，可以点击「在本机打开」。HTTP 和 HTTPS 控制台均通过新标签页访问 `http://l-<originId>.<loginRef>.localhost:<port>`。固定启动器只监听 IPv4 回环地址，端口由系统分配，无需开放入站端口。浏览器需要能将该主机名解析到回环地址，代理也应绕过该地址。每次从控制台打开，避免收藏临时交接地址。直连可以节省页面、工作区文件和终端的中转带宽，登录、授权和企业功能仍须连接平台。

- **升级旧设备**时，按上面的首次接入步骤更新固定启动器。控制连接双方都支持 `directApi: 2` 才显示「在本机打开」。仅替换运行包不会升级交接协议。若仍在使用旧运行包，再执行「更新并重启」。旧设备可以继续普通「打开」。
- **在其他电脑上误点**或浏览器无法访问回环地址时，新标签页可能显示连接失败。请关闭该标签页，回到原控制台。约 5 秒后，平台确认本次连接已取消，工作台卡片会显示提示。选择卡片下方的「打开」即可使用中转。平台不会自动切换。
- **平台暂时不可达**时，已有终端和文件流可维持到上次成功复核后的第 30 秒。新请求和同一连接上新开的业务流都需要通过授权，失败后请在平台恢复后重试。明确撤权或登录过期会提前断开。恢复后如果页面仍无法连接，从控制台重新打开。

设备通过控制台域建立控制连接。代理保留 `Authorization` 和原始 `Host`，控制、数据通道到达同一实例。第 1 步的控制台代理转到 5173 后，内置 Nginx 会分流这些请求。移除发行目录环境变量并重新加载服务可关闭本地入口。
