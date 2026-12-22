# 在 Linux 上部署独立 DSH 应用

[English](README.en.md)

选择 Docker Compose 或直接使用 Node.js 部署。两种方式都在解压目录中执行命令。

## 部署前检查

- 使用 Linux x86_64 或 ARM64 和专用低权限账号。至少预留 2 GiB 磁盘空间，另加插件解压所需空间。
- 在压缩包所在目录运行 `sha256sum *.tar.gz`，与下载页的 SHA-256 核对。检查插件代码、分发许可、二进制文件和解释器是否适合目标环境。
- 首次安装需要访问 npm。使用 Docker 时还需拉取官方 Node.js 镜像。

## 方式一　Docker Compose

启动应用。首次安装插件可能需要几分钟。

```sh
docker compose up -d --build
docker compose logs -f app
```

看到 `Native Web and Bundle inventory ready` 后，按 Ctrl+C 退出日志查看，再读取私有启动链接。

```sh
docker compose exec app cat data/launch.url
```

Compose 将数据保存在挂载到 `/app/data` 的命名卷中。默认项目名取自解压目录名，末尾的短摘要用于区分不同的应用包。

同时部署多个应用时，在各自的目录中把 `.env.example` 复制为 `.env`，设置不同的 `DSH_PORT`。如果重命名目录或并行部署同一个包，还要分别设置唯一的 `COMPOSE_PROJECT_NAME`，避免共用数据卷。

## 方式二　Node.js 24.24.0 和 npm

如需更改端口，在启动前设置环境变量 `DSH_PORT`。保留整个解压目录，包括安装依赖的 `runtime/` 和存放插件的 `plugins/`。

```sh
./install.sh
./start.sh
```

启动完成后，保持当前终端运行，在另一个终端进入同一目录读取私有启动链接。

```sh
cat data/launch.url
```

## 访问与配置

启动链接包含 DSH 登录令牌，浏览器打开后会换取会话 Cookie。链接仅供本人使用，请勿分享、上传或写入日志。

默认仅绑定宿主机回环地址。远程访问建议使用 SSH 端口转发。将 `user@host` 换成服务器账号和地址，按需调整端口。

```sh
ssh -L 3080:127.0.0.1:3080 user@host
```

如需使用可信反向代理，将 `DSH_PUBLIC_URL` 设为专用 HTTPS 源，不带路径。仅转发匹配该源的请求，保留原始 Host、Origin、WebSocket 升级头和 Cookie 作用域。避免通配监听或跨应用共享域名。

应用按插件默认配置加载。源工作台的个人设置和授权不会迁移。首次使用请在 DSH 设置中配置模型、API Key 和业务凭据，分别验证 Agent、Skill、MCP 和插件服务。页面可访问时，外部依赖仍可能需要配置。

## 备份与故障处理

- 停机后备份 `data/home`、`data/agents` 和 `data/workspace`。使用 Docker 时请备份命名卷中的对应目录。
- 重启同一应用包会复用已有数据。部署不同版本时请使用新目录和独立数据卷。
- 安装失败时，修复网络、磁盘空间、权限或依赖问题后，用同一应用包重试。
- 校验失败时，请重新获取可信包，保留现有数据。
