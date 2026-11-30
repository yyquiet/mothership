# Mothership

## 介绍

Mothership 是基于 DeepSeek Harness（DSH）的企业 Agent 控制层，为团队统一管理成员工作台、模型和企业资源。

管理员在控制台管理组织、邀请成员、分配沙盒并发布资源；成员按需进入自己的 DSH 工作台。对话界面与执行引擎使用原生 DSH，控制层负责身份、权限、资源分发和运行环境管理。

## 能力说明

- **组织与成员管理**：邀请制账号、组织角色、停用与恢复；移出组织时可保留或删除工作台。
- **独立工作台**：选择资源池、镜像、计算配额、存储预留与期限，按需进入原生 DSH；持久化工作台在停止、重启及到期后保留文件。
- **运行资源**：系统管理员按资源池、节点和运行实例查看分配情况，可接入数量或资源配额模式的自建节点。
- **企业模型接入**：通过 LiteLLM 统一接入 OpenAI 兼容和 Anthropic 模型，按组织授权，按平台账号管理费用预算和聚合用量。
- **系统资源发布**：上传完整 Skill 包、在线配置 HTTP/stdio MCP、组合指令与多选依赖的定制 Agent；独立授权为无、全部组织或指定组织。
- **可选知识库**：关联 WeKnora 文档库、复制配置模版、管理资料并通过 DSH 受控检索；高级配置使用受保护的原生页面，知识引擎[独立部署](docs/operations/knowledge.md)。
- **版本与权限管理**：配置先保存草稿再发布；Agent 固定依赖，管理员确认后更新。支持下架、恢复和受影响引用查询，调用时校验当前授权。
- **个人资源接入**：成员可在自己的 DSH 中接入第三方模型、MCP 和插件。

## 快速开始

需要 Docker Engine 或 Docker Desktop，以及 Docker Compose 2.20.0+，并支持运行 privileged Linux 容器。以下命令在项目根目录执行。

初始化本地配置；已有配置时跳过此步：

```sh
./scripts/stack init
```

编辑 `deploy/private/compose.env`，配置管理员邮箱和密码（模型供应商在登录后的「模型网关」配置），先启动依赖并验证本地工作台存储：

```sh
./scripts/stack configure
./scripts/stack up deps
./scripts/stack verify-persistence
```

验证成功后，将私有配置中的 `SANDBOX_VERIFIED_PERSISTENCE` 设为 `true`，再启动完整服务。

```sh
./scripts/stack configure
./scripts/stack up all
```

默认访问 [http://localhost:5173](http://localhost:5173)，使用 `deploy/app.env` 中的 `ADMIN_EMAIL` 和 `ADMIN_PASSWORD` 登录。登录后创建组织、邀请成员、发布资源并分配沙盒。

本地源码开发见[开发规范](docs/developer/development.md)，域名、模型与 MCP 配置见[部署与运维](docs/operations/deployment.md)。

## 文档指引

完整目录见[文档导航](docs/README.md)。

| 文档 | 内容 |
| --- | --- |
| [当前架构](docs/arch/architecture.md) | 包职责、模块边界和运行结构 |
| [开发规范](docs/developer/development.md) | 本地开发、测试、模块创建与协作约定 |
| [界面规范](docs/developer/ui-guidelines.md) | 共享主题、页面组件与界面检查 |
| [部署与运维](docs/operations/deployment.md) | 部署、配置、升级、迁移与备份 |

## 贡献

欢迎通过 Issue 反馈问题，或提交 Pull Request 改进代码、文档和测试。开始前请阅读[协作说明](AGENTS.md)和[开发规范](docs/developer/development.md)。

每次改动围绕一个明确问题，补充必要的测试和文档，并在 Pull Request 中说明改动内容与验证结果。

## 许可证

本项目采用 [Apache License 2.0](LICENSE)。第三方组件遵循各自的许可证。
