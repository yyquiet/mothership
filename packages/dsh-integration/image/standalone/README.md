# Linux 独立应用 / Standalone Linux application

核对下载页的 SHA-256（`sha256sum *.tar.gz`），审阅插件代码及分发许可后再解压部署。使用 Linux x86_64 或 ARM64、专用低权限用户，预留至少 2 GiB 加插件解压空间。首次安装需访问 npm，容器还需拉取官方 Node 镜像。二进制及解释器须适配目标机器。

Compare `sha256sum *.tar.gz` with the download receipt and review code and redistribution rights before deploying. Use a dedicated unprivileged user on Linux x86_64 or ARM64. Allow 2 GiB plus space for unpacked plugins. First install needs npm access and, for containers, the official Node image. Check native binaries and interpreter requirements.

## Docker Compose

在解压目录运行以下命令。首次启动安装插件可能需要几分钟。启动完成后用第二条命令读取私有链接。数据保存在挂载到 /app/data 的 Compose 命名卷。默认项目名取自解压目录，其中的短摘要用于区分内容。多套应用同时运行时，请各自复制 .env.example 为 .env，设置不同的 DSH_PORT。若重命名目录或并行部署同一包，请在各自的 .env 中设置不同的 COMPOSE_PROJECT_NAME，避免共用数据卷。

Run these commands in the extracted directory. Allow several minutes for plugin installation before reading the private link. A named volume persists /app/data. Compose derives the default project name from the extracted directory, which includes a short content hash. To run multiple deployments, copy .env.example to .env in each directory and set distinct DSH_PORT values. If you rename directories or run multiple copies of the same package, also set a unique COMPOSE_PROJECT_NAME in each .env to keep data volumes separate.

```sh
docker compose up -d --build
docker compose exec app cat data/launch.url
```

## Linux + Node.js 24.24.0 + npm

在解压目录运行以下命令，另开终端读取链接。可通过环境变量 DSH_PORT 调整端口。私有依赖保存在 runtime/，保留整个交付目录及 plugins/。

Run in the extracted directory. Read the link in a separate terminal. Set DSH_PORT to change the port. Keep runtime/, plugins/ and the entire application together.

```sh
./install.sh
./start.sh
# 另一终端 / separate terminal
cat data/launch.url
```

## 访问与运维 / Access and maintenance

启动链接含原生 DSH 登录令牌，浏览器访问后使用会话 Cookie。仅限本人使用，禁止分享、上传或写入日志。默认仅绑定宿主回环地址。远程访问优先使用 SSH 端口转发，例如 `ssh -L 3080:127.0.0.1:3080 user@host`。如需可信反向代理，将 DSH_PUBLIC_URL 设为专用 HTTPS 源（不带路径），仅转发对应 Host，保留原始 Host、Origin、WebSocket 升级头和 Cookie 作用域。勿开放通配监听或跨应用共享域名。

The private URL contains a native DSH login token exchanged for a session cookie. Never share or log it. Use a single operator, loopback and SSH port forwarding as above. For a trusted reverse proxy set DSH_PUBLIC_URL to a dedicated HTTPS origin without a path. Forward only its exact authority, preserving Host, Origin, WebSocket upgrades and cookie scope. Avoid wildcard listeners and shared domains.

首次使用在原生设置中配置模型、API Key 和业务凭据。业务包保留出厂配置。源工作台的个人设置和授权不会迁移。检查 Agent、Skill、MCP 和插件服务，页面可打开不代表外部依赖可用。停机备份 data/home、data/agents 和 data/workspace。重启复用原数据。同一包安装失败可修复网络、空间、权限或依赖后重试。校验失败请重新获取可信包，不要覆盖现有数据。不同版本使用新目录和独立卷。

Set the model, API key and service credentials in native settings. Only Bundle defaults travel. Test agents, skills, MCP servers and plugin services separately from Web readiness. Stop the app before backing up data/home, data/agents and data/workspace. Restart reuses data. Correct network, storage, permission or dependency problems and retry installation with the same package. For integrity errors obtain a clean copy. Use a fresh directory and volume per version.
