# 本地源码开发部署

用 Docker 跑数据库、模型网关和沙盒节点，用宿主机上的 Bun 和 Vite 跑 API 和前端。改代码时可以直接看效果。以下命令在仓库根目录执行。

## 1. 准备开发环境

安装 Git、Bun **1.4.3 或更高版本**、Docker Engine 或 Docker Desktop，以及 Docker Compose **2.20.0 或更高版本**。Docker 需要支持 privileged Linux 容器。首次运行会联网构建应用依赖和沙盒镜像。

```sh
git clone https://github.com/yyquiet/mothership.git
cd mothership
./scripts/stack init
```

首次运行会生成 `deploy/private/compose.env`，已有配置可继续使用。默认端口见下表。需要更换端口或管理员账号时，编辑私有配置并保留 `KEY='value'` 格式。

| 用途 | 默认地址或端口 |
| --- | --- |
| 浏览器控制台 | `http://localhost:5173` |
| 成员工作台 | `http://<workspace-id>.localhost:3001` |
| API | `http://localhost:3000` |
| PostgreSQL、LiteLLM 网关 | `15432`、`14000` |
| Cluster、工作台节点、工具节点 | `19228`、`19229`、`19429` |
| RustFS API、管理控制台 | `19000`、`19001` |

修改工作台监听端口时，同步设置 `WORKBENCH_PORT` 和 `WORKBENCH_PUBLIC_PORT`。Docker Desktop / OrbStack 默认通过 `http://host.docker.internal:<API_PORT>` 让沙盒回连 API。在 Linux 或远程节点上，把 `MOTHERSHIP_RESOURCE_ORIGIN` 设为沙盒内可解析、可访问的 API 地址。修改 HTTP 地址或端口时，同步更新 [MOTHERSHIP_INTERNAL_HTTP_ORIGINS](../operations/deployment.md#internal-http)。开发 API 监听所有网卡，请使用受控网络。

从控制台端口登录时，Vite 用连接来源覆盖 `X-Forwarded-For` 与 `X-Real-IP`。Better Auth 按来源地址和接口限流。同机多个浏览器通过回环地址访问时会共用登录额度。收到 429 后按 `Retry-After` 等待再试。不要把开发 API 端口直接暴露到公网。

## 2. 启动依赖，验证工作台存储

```sh
./scripts/stack configure
./scripts/stack up deps
./scripts/stack verify-persistence
```

看到 `Verified UID 1000 persistence across two containers on the local Compose node.` 后，在 `deploy/private/compose.env` 中设置 `SANDBOX_VERIFIED_PERSISTENCE='true'`。如果失败，用 `./scripts/stack logs deps` 查看日志，修复后重试；验证通过才能启用新工作台分配。

`./scripts/stack up deps` 从实际底座提取 DSH 能力，写入 Git 忽略的 `packages/dsh-integration/dist/plugin-image-catalog.json`。切换版本或更换底座后重新执行。单独使用 `bun run dev` 或 `bun run start` 时，启动前会通过 Docker 自动生成。也可以在仓库根目录执行 `bun run dsh:catalog` 为直接运行源码和单独构建插件准备清单。单元测试在测试进程内使用小型夹具，无需先构建镜像。

## 3. 启动源码并登录

```sh
./scripts/stack configure
bun install --frozen-lockfile
bun run dev:stack
```

`dev:stack` 会加载生成的 `deploy/app.env`，先运行数据库迁移和管理员初始化，再启动 API watcher 和 Vite。打开 `http://localhost:5173`（改过端口就用自己的 `WEB_PORT`），用私有配置中的 `ADMIN_EMAIL` 和 `ADMIN_PASSWORD` 登录。

启用持久化后，`dev:stack` 默认复用 `data/cloud-dsh-release`，目录不存在时自动构建完整运行包。也可指定其他路径。首次从同名旧底座切换需执行 `DSH_BUILD=true ./scripts/stack up deps`，备份后按[运行包发布](../operations/deployment.md#发布云端-dsh-运行包)更换实例。之后修改 Relay、启动逻辑或扩展时输出到新目录，使用新路径重启控制层，成员确认后在原容器内更新。

```sh
./scripts/stack build-dsh-release data/cloud-dsh-release-new
MOTHERSHIP_DSH_RELEASE_DIR="$PWD/data/cloud-dsh-release-new" bun run dev:stack
```

要测试 DSH 模型对话，先创建组织，在「模型网关」添加模型、测试、启用并授权组织，再给测试账号设置非零预算、分配工作台。只调试控制台页面时，可直接开始开发。

## 日常开发

- **结束开发**时按 Ctrl+C 停止 API 和 Vite，Docker 依赖继续运行。下次直接执行 `bun run dev:stack`。
- **停止 Docker 依赖**用 `./scripts/stack stop deps`。再启动时先运行 `./scripts/stack up deps`，再启动源码。用 `./scripts/stack status deps` 查看状态。
- **修改配置**后运行 `./scripts/stack configure`，重新启动受影响的依赖和源码进程。切换到完整 Compose 部署前先停止源码进程，两种模式共用端口和数据。
- **测试与检查**使用独立测试库。RustFS 的真实存储验收可在开发机运行 `MOTHERSHIP_TEST_RUSTFS_LIVE=1 bun test app/server/__tests__/s3-live.test.ts`，它会创建独立 Compose 项目和临时卷。[开发规范](development.md)
