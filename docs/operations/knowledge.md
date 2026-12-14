# 知识库独立部署与运维

知识服务是可选项，Mothership 默认 `KNOWLEDGE_PROVIDER=disabled`。主栈不启动、等待或停止知识服务。当前适配官方 WeKnora v0.9.1，不维护上游补丁；关键词兼容问题等待正式版本修复，平台首期使用语义检索。

## 单独启动 WeKnora

```sh
cp deploy/knowledge/.env.example deploy/private/knowledge.env
chmod 600 deploy/private/knowledge.env
# 修改私有文件中的全部占位密钥、初始管理员邮箱和外部地址
docker compose --env-file deploy/private/knowledge.env -f deploy/knowledge/compose.yaml config --quiet
docker compose --env-file deploy/private/knowledge.env -f deploy/knowledge/compose.yaml up -d --wait
```

默认受保护入口为 `http://localhost:39980`，原生页面与 API 共用该入口。数据库、Redis、原生 app 和 frontend 均不映射主机端口，只有 gateway 暴露端口。浏览器访问原生入口的 hostname 必须与 `MOTHERSHIP_URL` 相同，可使用不同端口；不能混用 `localhost` 和 `127.0.0.1`，也不支持跨域共享登录。

为该空间创建服务 API Key，能力为 `retrieve`、`ingest`、`manage_kbs`；使用创建时一次性返回的明文 token，保留在私有配置中，不复制列表中的显示值。该 key 用于平台基础管理，不能替代浏览器登录。关联的所有库必须属于同一受管空间；普通成员不应获得这个 key。

在主栈私有 `deploy/private/compose.env` 配置：

```dotenv
KNOWLEDGE_PROVIDER='weknora'
WEKNORA_URL='http://localhost:39980'
WEKNORA_FRONTEND_URL='http://localhost:39980'
WEKNORA_API_KEY='<空间服务 token>'
WEKNORA_INSTANCE_ID='weknora'
WEKNORA_WORKSPACE_ID='<原生空间数字 ID>'
WEKNORA_MCP_ENDPOINT_ID='<只读 MCP 端点 ID>'
WEKNORA_MCP_TOKEN='<端点一次性返回的 token>'
```

然后运行 `./scripts/stack configure`，重新加载 Mothership。完整容器部署必须把 `WEKNORA_URL` 改为该容器可达的 gateway 地址；`WEKNORA_FRONTEND_URL` 则必须是浏览器可访问的受保护页面 origin。不要把宿主机 localhost 当成另一个容器。

在 WeKnora 受管空间的 MCP 管理中创建一个专用只读端点，只允许 `list_knowledge_bases`、`search_knowledge`、`list_documents`、`read_document`。知识库范围选择该空间的全部库，后续新库即可自动进入目录；Mothership 代理按每个库的授权再次收窄。将端点 ID 和一次性 token 填入上述两项配置。端点 token 与管理 API Key 各自承担原生鉴权和受保护入口鉴权，两者只留在平台服务端，不配置到 DSH。缺少这两项时基础管理仍工作，DSH 知识工具返回不可用；两项必须同时配置。

设置 `KNOWLEDGE_PROVIDER=disabled` 并重新加载可关闭功能，不删除原生资料或平台关联。上游暂时离线时主平台仍启动，知识页显示连接异常；恢复后重新读取。修改 `WEKNORA_INSTANCE_ID` 会使旧绑定不可用，应在明确迁移后处理，不能把其他引擎冒充原实例。

## 保护原生入口

独立栈的 gateway 对每个原生页面和 API 请求调用主平台 `GET /api/knowledge-native/authorize`，只检查本地登录与系统管理员资格，不在授权检查中请求 WeKnora。主平台不可达或返回异常时拒绝转发。仅有 WeKnora 的旧 JWT 或原生登录态不能绕过检查；普通成员继续从 DSH 受控检索。

在独立栈私有配置中，`MOTHERSHIP_AUTH_ORIGIN` 必须是 gateway 容器可访问的主平台地址，不带路径或尾斜杠。本地宿主机运行 API 时可用 `http://host.docker.internal:3000`，Compose 已配置 host-gateway；主平台也在容器内时填写其可达地址。此地址与浏览器使用的 `MOTHERSHIP_URL` 可以不同，返回登录页面仍使用主平台配置的公开地址。

Nginx 转发浏览器 Cookie，并覆盖原始方法与 Origin 的专用请求头。浏览器 POST、PUT、PATCH、DELETE 必须来自配置的原生入口 Origin；缺少 Origin 或来自其他站点均拒绝。有效的 `X-API-Key` 由主平台与私有 `WEKNORA_API_KEY` 恒时比较，允许平台适配器的机器调用；这个 key 不写入 Nginx、原生前端或成员沙盒。原生服务仍独立校验 key 的实际空间与能力。

初次安装需要先让主平台挂载授权插件，才能从受保护页面配置原生服务：

1. 在主平台私有配置启用 knowledge，填写受保护入口地址，暂用随机的临时 `WEKNORA_API_KEY` 启动；临时值仅用于装配入口，不会获得 WeKnora API 权限。
2. 登录 Mothership 系统管理员账号，再打开原生受保护入口，注册配置的初始原生管理员、建立专用托管空间，并配置 Embedding 模型。
3. 为托管空间创建前述服务 API Key 和专用只读 MCP 端点，将一次性明文 token 填入各自配置项，替换主平台的临时值，填写空间 ID 并重新加载主平台。普通成员不得获得这些 token。

未登录的 HTML 页面导航会跳转主平台 `/knowledge`；API 保留 401，权限不足保留 403。主平台退出、停用或撤销系统管理员资格后，旧浏览器 Cookie 的下一次请求被拒绝。此边界不会删除 WeKnora 内部的账号、成员关系或原生会话；运维可继续撤销对应原生权限。不得额外发布原生 app/frontend 的端口，也不能让正式入口代理绕过 gateway 直连它们。

Cookie 共享需要相同 hostname，生产环境应让两端都通过 TLS 入口访问。Nginx 只对 `MOTHERSHIP_AUTH_ORIGIN` 与 `WEKNORA_FRONTEND_UPSTREAM` 使用 envsubst，保留请求变量；修改模板后用独立 Compose 重建 gateway。授权发生在每次 HTTP 请求和连接握手时，已建立的长连接不会逐帧重验；紧急收回时关闭相应连接或重启 gateway。

## 可选 OIDC

Mothership 私有配置增加：

```dotenv
WEKNORA_OIDC_CLIENT_ID='mothership-weknora'
WEKNORA_OIDC_CLIENT_SECRET='<至少32字符的随机客户端密钥>'
```

原生独立服务私有配置对应设置：

```dotenv
OIDC_AUTH_ENABLE=true
OIDC_AUTH_ISSUER_URL=https://console.example.com/api/auth
OIDC_AUTH_DISCOVERY_URL=https://console.example.com/api/auth/.well-known/openid-configuration
WEKNORA_OIDC_CLIENT_ID=mothership-weknora
WEKNORA_OIDC_CLIENT_SECRET=<同一客户端密钥>
```

Compose 固定启用 S256 PKCE，映射 `name`/`email`，只注册与 `WEKNORA_FRONTEND_URL` 匹配的 `/api/v1/auth/oidc/callback`。Compose 同时将外部地址传给原生 app 的 `FRONTEND_BASE_URL`：v0.9.1 用它构造 OIDC 回调和登录结果落点，`APP_EXTERNAL_URL` 不能代替它。生产环境应将 `WEKNORA_FRONTEND_URL` 配为浏览器实际访问的 HTTPS origin；即使原生 frontend 到 app 使用 HTTP，OIDC 的 `redirect_uri` 仍须为该 HTTPS origin 下的固定回调。

使用浏览器和原生容器都能访问、且有正确 Cookie 域的稳定控制台域名。原生 SSRF 校验可能拒绝私有网络中的 IdP；仅将实际控制台域名加入 `SSRF_WHITELIST_EXTRA`，不要放开任意目标。

完成后重新加载两端，在知识库服务状态查看单点登录状态。具体库通过受保护的 `/mothership/knowledge/:id` 启动页完成登录后定位；全局入口仍进入库列表。升级本功能后需重建 gateway，使新的启动路径代理生效。首次原生账号还需原生管理员加入托管空间并授予 admin；同邮箱的既有账号需核实其成员身份。这个步骤不能用共享管理员凭据注入代替。

OIDC 仅决定认证，原生会话和权限独立存在。上节的受保护入口会拒绝已降权、停用或退出平台的浏览器后续请求；WeKnora 内部权限仍应按需要移除或撤销，不能把一次 OIDC 授权视为永久管理权限。

<a id="internal-http"></a>
### 受信内网 HTTP 单点登录

仅在受控网络临时使用。OIDC 标准要求 TLS，HTTP 无法保护会话 Cookie、授权码、客户端密钥和令牌，PKCE 也无法防止链路篡改。只开放受保护的浏览器入口，确保同一主机上其他端口的服务可信，因为 Cookie 不按端口隔离。

保留上面的服务、客户端和密钥配置。主栈 `deploy/private/compose.env` 中的示例沿用默认沙盒地址和本地工作台域名。使用独立工作台域名时，另加[工作台子域规则](deployment.md#internal-http)。

```dotenv
MOTHERSHIP_URL='http://100.64.0.10:5173'
WEKNORA_FRONTEND_URL='http://100.64.0.10:39980'
MOTHERSHIP_INTERNAL_HTTP='true'
MOTHERSHIP_INTERNAL_HTTP_ORIGINS='http://100.64.0.10:5173,http://100.64.0.10:39980,http://host.docker.internal:3000'
```

如果同一台机器的全部端口都可信，前两条可合并为 `http://100.64.0.10:*`。也可以把两端 IP 都换成同一个内网域名。浏览器和 WeKnora app 容器须能按公开地址访问控制台。默认回环监听不能直接从其他设备访问，建议仅通过绑定私网地址的代理转发控制台和知识库 gateway，保留 Host 和端口。保持 `MOTHERSHIP_AUTH_ORIGIN`、`WEKNORA_URL` 为各自容器可达的服务地址。

独立栈 `deploy/private/knowledge.env` 同步配置以下值。

```dotenv
WEKNORA_FRONTEND_URL=http://100.64.0.10:39980
OIDC_AUTH_ENABLE=true
OIDC_AUTH_ISSUER_URL=http://100.64.0.10:5173/api/auth
OIDC_AUTH_DISCOVERY_URL=http://100.64.0.10:5173/api/auth/.well-known/openid-configuration
SSRF_WHITELIST_EXTRA=100.64.0.10
```

WeKnora v0.9.1 支持此 HTTP 流程。原生出站白名单按主机生效，范围不限于 OIDC，只加受控的控制台 IP 或域名，不带协议、端口或网段。Mothership 只登记 `http://100.64.0.10:39980/api/v1/auth/oidc/callback`，授权与换码均精确比较，通配符不会进入回调地址。

运行 `./scripts/stack configure`，按原部署方式重新加载主栈，再用本文开头的 Compose 命令更新独立栈。使用无原生登录态的浏览器登录平台管理员，确认知识库服务状态显示“已启用单点登录”，从“新建知识库”点击“去 WeKnora 创建”，应直接进入原生库列表。若失败，先检查控制台发现文档的 `issuer` 与独立栈配置是否一致，并确认 app 容器可以访问发现、令牌和 JWKS 地址。

**切回 HTTPS** 时，先配好两端证书与代理，再同步修改控制台、两份前端地址、issuer 和发现地址，检查工作台的 HTTPS 域名与对外端口。删除对应的 HTTP 规则。沙盒回连和运行包也切换至 HTTPS 后，将总开关设为 `false` 并清空列表。重新生成配置、加载两端、重新登录并复测，撤除旧的 HTTP 入口。仍需访问私网 IdP 时保留必要的主机白名单。

## 任务、备份与升级

资料接收、建立索引、就绪分别展示。删除 202 和替换处理中会保留操作标识、目标文档和维护状态，后台每十秒对账；不要直接清空任务表解除维护，否则旧内容可能重新被交付。创建响应未知时应先在原生后台核实是否已建库，再用已有库关联，不重复点击创建新对象。

备份独立项目的 PostgreSQL、原文件卷和全部私有密钥；Redis 包含未完成处理队列。Mothership 的库关联、组织授权、操作恢复和 OIDC 状态保存在主平台 PostgreSQL，需与原生资料协调恢复；`BETTER_AUTH_SECRET`、原生 `JWT_SECRET` 和 `SYSTEM_AES_KEY` 都要保留。docreader 临时卷属于处理临时文件，原始资料以原生文件卷为准。

```sh
docker compose --env-file deploy/private/knowledge.env -f deploy/knowledge/compose.yaml ps
docker compose --env-file deploy/private/knowledge.env -f deploy/knowledge/compose.yaml logs --tail=100 app
docker compose --env-file deploy/private/knowledge.env -f deploy/knowledge/compose.yaml stop
```

升级只修改独立栈版本并验证适配，不要求重建主平台其他基础服务。首次接入知识库需使用包含知识库适配的 DSH 镜像；从平台自建工具迁移到官方 MCP 只更新平台服务和端点配置，无需改 DSH 或 WeKnora 源码。普通预设通过清单中的工具修订自动重新发现；已持有旧定制 Agent 作用域的会话应重新打开，必要时重启对应工作台以释放旧工具连接。不要删除独立项目的数据卷作为升级步骤。
