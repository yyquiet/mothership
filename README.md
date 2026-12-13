<p align="center">
  <strong>简体中文</strong> · <a href="README.en.md">English</a>
</p>

<p align="center">
  <img src="docs/assets/readme/hero.svg" alt="Mothership — 让团队一起开发、发布和共享智能体应用" width="100%" />
</p>

<p align="center">
  <strong>企业自部署的 DSH 控制平台</strong><br />
  浏览器里的独立工作台 · 以插件共享应用 · 集中管理企业资源与权限
</p>

<p align="center">
  <a href="#快速开始">快速开始</a> ·
  <a href="#能力说明">产品能力</a> ·
  <a href="docs/operations/deployment.md">生产部署</a> ·
  <a href="docs/arch/architecture.md">架构说明</a> ·
  <a href="LICENSE">Apache 2.0</a>
</p>

## 介绍

**Mothership 让团队在企业自己的平台上，协作开发、发布和共享智能体应用。**

平台集中托管 DeepSeek Harness（DSH）工作台。成员通过浏览器进入自己的独立环境，无需在本地安装 DSH；模型、沙盒、Skill、MCP、知识库和插件由企业统一管理，按组织授权使用。

以插件为载体，开发者可以把业务界面、工具和流程封装成应用，从自己的工作台投稿；管理员审核、发布并授权后，其他成员即可在 DSH 中安装使用。一次开发的成果，可以在团队中共享，并随版本持续改进。

## 能力说明

### 用 DSH 同款插件机制定制企业控制台

**一套 Mothership 主线，每家企业独立维护自己的定制。** 控制台和 DeepSeek Harness 都使用 Cordis 管理插件。企业可以把专属业务做成独立发布的扩展包，部署时按需安装，让不同客户共享平台更新，减少长期维护客户分支的成本。

企业团队可以按自己的节奏交付业务，让定制功能融入控制台原有的操作流程。平台升级时，团队可以单独验证和适配受影响的扩展。

[了解控制台插件机制与适用场景](docs/arch/console-extensions.md) · [开发第一个插件](docs/developer/console-plugin-development.md) · [安装、升级与恢复](docs/operations/console-extensions.md)

### 让插件成为团队共享的应用

从开发者的工作台，到企业插件目录，再到同事的工作台，应用有完整的交付路径。

![插件协作流程：开发与构建、投稿与检查、审核与授权、安装与使用](docs/assets/readme/plugin-workflow.svg)

1. **开发与构建**：在 DSH 工作台中开发插件，构建完成后从「我的投稿」选择项目，预览实际发布文件。
2. **投稿与检查**：检查兼容性、依赖与发布内容；遇到问题，可复制诊断和修复说明，交给 DSH 修改后重新检查。
3. **审核与发布**：管理员逐版审阅投稿，发布版本，设置可使用的组织并启用插件。
4. **安装与共享**：获授权的成员从「企业插件」查看详情、安装、启停，并按需更新到新版本。

![企业插件中心：集中管理团队投稿、发布版本和组织授权](docs/assets/readme/plugin-center.png)

<p align="center"><sub>企业插件中心：应用版本与组织授权集中管理。截图来自开发环境，投稿者名称已脱敏。</sub></p>

插件可以声明固定版本的企业资源依赖。发布和使用时，平台会一起检查插件及其依赖的授权；管理员撤销权限后，工作台在下一次成功同步时停用受管插件。

在 [mothership-dsh-plugins](https://github.com/yyquiet/mothership-dsh-plugins) 浏览 DSH 工作台插件，查看源码和安装说明。

### 每位成员，一个独立的 DSH 工作台

- **打开浏览器即可进入**：企业统一部署和维护环境，成员使用原生 DSH 对话界面与执行引擎。
- **工作资料持续保留**：持久化工作台在停止、重启和到期后保留文件，按工作台生命周期管理数据。
- **运行资源按需分配**：管理资源池、节点、镜像、CPU、内存、存储预留与使用期限，查看实例状态和就绪情况。
- **企业资源与个人接入并存**：成员使用企业授权的能力，也可以在自己的 DSH 中接入第三方资源。

### 模型、知识与工具，统一供给

![Mothership 概览：团队通过浏览器访问 DSH 工作台，平台统一提供资源和企业管理能力](docs/assets/readme/platform.svg)

| 资源 | 团队可以做什么 |
| --- | --- |
| **模型** | 通过 LiteLLM 接入 OpenAI 兼容与 Anthropic 模型，统一管理模型访问、账号预算和聚合用量。 |
| **沙盒** | 分配独立的成员工作台和工具运行环境，集中管理资源池、节点与实例。 |
| **Skill** | 导入完整 Skill 包，预览文件与版本差异，发布并分发给获授权的组织。 |
| **MCP** | 在线配置 HTTP / stdio MCP，测试工具能力，由平台托管企业连接与上游凭据。 |
| **定制 Agent** | 组合指令、Skill、MCP 和知识库，发布固定依赖版本的 DSH 预设。 |
| **知识库** | 可选接入独立部署的 WeKnora，管理资料并在 DSH 中按授权检索。 |
| **插件** | 从成员工作台投稿，逐版审核、发布和授权，在团队中共享可安装的智能体应用。 |

### 组织、权限和模型网关，集中管控

![模型网关：统一接入企业模型，管理测试状态、组织授权、个人配额与用量](docs/assets/readme/model-gateway.png)

<p align="center"><sub>模型网关：统一接入与授权，集中管理预算和用量。截图中的企业网关地址已脱敏。</sub></p>

- **用户与组织**：邀请成员加入，区分平台与组织管理职责，管理账号、组织和成员的启停状态。
- **资源访问权限**：按全部组织或指定组织授权；配置、发布和授权独立管理，分发及调用时再次校验权限。
- **模型网关与用量**：集中管理供应商接入和组织授权，按平台账号设置预算、查看跨组织消费与 Token 用量。
- **版本与变更**：资源先保存草稿再发布，保留版本与操作记录；查看依赖引用和变更影响，管理下架与恢复。
- **企业凭据托管**：模型供应商、企业 MCP 等上游密钥保留在控制层与网关侧，不分发到成员 DSH 沙盒。

## 快速开始

准备 Docker Engine 或 Docker Desktop、Docker Compose **2.20.0+**，以及支持 privileged Linux 容器的运行环境。首次启动会构建应用与沙盒镜像，请预留相应时间和主机资源。

### 1. 获取源码并初始化配置

```sh
git clone https://github.com/yyquiet/mothership.git
cd mothership
./scripts/stack init
```

编辑 `deploy/private/compose.env`，配置管理员邮箱和密码。已有配置时跳过初始化。

### 2. 启动依赖，验证工作台存储

```sh
./scripts/stack configure
./scripts/stack up deps
./scripts/stack verify-persistence
```

验证成功后，在 `deploy/private/compose.env` 中将 `SANDBOX_VERIFIED_PERSISTENCE` 设为 `true`。

### 3. 启动平台

```sh
./scripts/stack configure
./scripts/stack up all
./scripts/stack status all
```

打开 **[http://localhost:5173](http://localhost:5173)**，使用本机 `deploy/app.env` 中的 `ADMIN_EMAIL` 和 `ADMIN_PASSWORD` 登录。

首次登录后，创建组织并邀请成员，在「模型网关」接入模型、授权组织并设置账号预算，再发布企业资源、分配成员工作台。初始模型目录为空，账号默认预算为 0，需要完成配置后才能调用企业模型。

生产环境的域名、HTTPS、工作台入口和备份配置见[部署与运维](docs/operations/deployment.md)。当前部署方案为单机部署，MCP 会话尚不支持多副本共享。

## 文档指引

| 文档 | 内容 |
| --- | --- |
| [本地源码开发部署](docs/developer/local-deployment.md) | 用 Docker 启动依赖，用 Bun 和 Vite 运行源码 |
| [生产部署](docs/operations/deployment.md) | 单机 HTTPS 部署、上线验收、升级与备份 |
| [控制台插件化](docs/arch/console-extensions.md) | 企业扩展、开发指引与版本管理 |
| [系统资源](docs/arch/system-resources.md) | 插件投稿、审核、资源发布、版本与授权 |
| [模型网关](docs/arch/model-gateway.md) | 模型接入、账号预算、费用与用量边界 |
| [知识库部署](docs/operations/knowledge.md) | 可选 WeKnora 服务的接入与运维 |
| [当前架构](docs/arch/architecture.md) | 包职责、模块边界与运行结构 |
| [开发规范](docs/developer/development.md) | 本地开发、测试与模块创建 |
| [HTTP API 契约](docs/developer/development.md#http-api) | REST 路径、版本、响应格式、协议例外与变更验收 |
| [界面规范](docs/developer/ui-guidelines.md) | 品牌、共享主题与页面组件 |

更多内容见[完整文档目录](docs/README.md)。

## 贡献

欢迎通过 [Issue](https://github.com/yyquiet/mothership/issues) 分享使用场景、反馈问题，或提交 [Pull Request](https://github.com/yyquiet/mothership/pulls) 改进代码和文档。

开始前请阅读[协作说明](AGENTS.md)和[开发规范](docs/developer/development.md)。每次改动围绕一个明确问题，补充必要的验证，并在 Pull Request 中说明改动内容与结果。

涉及接口变更时，请按 [HTTP API 契约](docs/developer/development.md#http-api) 检查服务端和调用方，在 Pull Request 中说明兼容性影响和 `bun run check:api` 的结果。

## 许可证

Mothership 采用 [Apache License 2.0](LICENSE)。第三方组件遵循各自的许可证。
