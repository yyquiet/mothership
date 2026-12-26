# Mothership 文档

## 控制台界面

[Agent 开发入口](developer/design-system/README.md) · [品牌与视觉基础](developer/design-system/foundations.md) · [页面模式](developer/design-system/patterns.md) · [组件索引](developer/design-system/components.md) · [视觉验收](developer/design-system/acceptance.md)

本轮改造与验收进度见 [#8 与 #86 的全站设计与主题扩展交付要求](design/console-redesign.md)，包含[逐页清单](design/console-redesign.md#页面清单)、[业务边界](design/console-redesign.md#业务边界)和[工作台升级与回退矩阵](operations/console-extensions.md#试用主题升级与工作台兼容)。上线操作见[控制台扩展运维](operations/console-extensions.md#主题安装与恢复)。

## 控制台插件

[能力与架构](arch/console-extensions.md) · [企业开发指南](developer/console-plugin-development.md) · [主题扩展规范](developer/theme-extension.md) · [安装与恢复](operations/console-extensions.md) · [示例](../examples/console-extensions/) · [开发 Skill](../skills/mothership-console-plugin-development/SKILL.md)

成员在 DSH 中开发、投稿和安装应用请看[原生插件投稿](arch/system-resources.md#dsh-插件投稿)。

## 目录与入口

| 目录 | 内容与使用规则 | 当前文档 |
| --- | --- | --- |
| `arch/` | 当前真实架构与模块边界，随实现同步维护 | [目录架构](arch/architecture.md)、[成员与授权](arch/authorization.md)、[系统资源](arch/system-resources.md)、[模型网关](arch/model-gateway.md)、[工作台持久化存储](arch/workspace-storage.md) |
| `developer/` | 开发、测试、模块创建规范 | [本地源码开发部署](developer/local-deployment.md)、[开发规范](developer/development.md)、[HTTP API 契约](developer/development.md#http-api)、[业务错误码](developer/development.md#business-errors)、[错误路径与验证清单](developer/error-coverage.md)、[界面规范](developer/ui-guidelines.md) |
| `operations/` | 部署、升级、迁移、备份、排障 | [生产部署](operations/deployment.md) |
| `design/` | 尚未完成或待评审的设计，不是真相来源 | [MOVO 功能对比与借鉴建议](design/movo-mothership-comparison-2026-11-29.md) |

## 文档维护规则

- 项目 README 按介绍、能力说明、快速开始、文档指引、贡献、许可证组织。界面风格、实现约束和详细运维步骤放在对应专题文档，README 通过链接引导。
- 新文档按职责放入以上目录；`docs/` 根目录仅保留本导航。包的 README 保留包自身的使用说明，通过相对链接引用公共规范；独立维护的 OpenSandbox Cluster 沿用其上游文档结构。
- `arch/`、`developer/` 和 `operations/` 描述当前实现或生效规则，只列已存在的接口、配置和命令。变更包职责、接口、开发方式或运维流程时，同步更新对应文档和入口链接。
- `design/` 文档注明评审或未完成状态，不能据此断言当前功能已经实现。设计落地后，将已确认且已实现的结论整理到上述当前文档，并清理已完成的设计内容。
- superpowers 自动生成的设计、计划等过程文档统一存放在 `docs/superpowers/`，由 Git 忽略，不提交，不作为当前架构或规范的依据。已经跟踪的文件停止跟踪，本地副本保留。
- 移动或删除文档时更新所有引用；私有部署信息、账号、密码和服务密钥不写入文档。
