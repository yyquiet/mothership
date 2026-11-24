# Docker Compose 部署实施计划

**目标：** 提供完整发布和仅依赖两种部署，并把现有本机体验切换到后者。

**架构：** `compose.dependencies.yaml` 拥有 PostgreSQL、Cluster、OpenSandbox 节点及 LiteLLM；`compose.yaml` 复用它并增加 API 和静态入口。`scripts/stack` 封装配置生成、镜像导入和启动顺序，运行期数据进持久卷，私有配置不提交。

## 任务与验收

- [x] 配置与依赖部署：创建 Compose、私有配置生成器、幂等节点初始化和演示上游。用 `docker compose config --quiet` 验证两种模式；构建 Cluster，检查节点和网关健康、鉴权与重复初始化。
- [x] 完整部署与开发入口：创建 API / Web Dockerfile、Nginx 配置、启动脚本与本地 Vite 配置。构建容器并在独立端口验证静态页、登录、迁移、节点与网关；执行 TypeScript 和应用检查。完成独立提交。
- [x] 本机迁移与文档：备份 PostgreSQL、Cluster SQLite、节点 Docker 数据和 OpenSandbox SQLite，迁移到 Compose 持久卷，停止旧进程后启动仅依赖模式及源码主服务。验证原账号、资源、三个沙盒和 HTTP / WebSocket，记录恢复路径及所有临时选择。完成独立提交。

不修改 DSH 或其他 Fenix 服务。迁移失败恢复旧容器及已备份的状态；不删除旧环境或持久卷。

验收结果、遇到的问题和回滚位置已记录在 `docs/development-decisions.md` 的 2026-11-24 小节。
