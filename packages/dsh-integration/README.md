# DSH 工作台镜像

默认镜像使用原生 DSH Web 0.2.2-rc.5。DSH 在沙盒内监听 loopback，3080 由认证中继监听。中继持有 DSH 启动令牌和内部 Web 会话；浏览器只获得 Mothership 工作台会话。OpenSandbox 创建时使用显式命令 `["node","/opt/mothership/relay.mjs"]`。

```sh
docker build -t mothership-dsh:dev packages/dsh-integration/image
```

部署时把镜像发布到 Cluster 节点可读的镜像仓库，并以 digest 配置 `DSH_IMAGE`。无企业配置时仍可运行原生 DSH。配置企业资源后，镜像拉取成员清单并生成独立的启动覆盖文件和文本 Skill 目录。官方模型、Skill、MCP、preset 插件负责注册；本包补每个 Agent 版本的字面系统指令和空白会话的默认模型。企业发布文件独立于持久卷上的个人 DSH 配置。

配置仍使用不可用的原厂默认模型且成员没有保存过默认设置时，中继在开放工作台前，通过 DSH 自己的设置接口保存一个已获授权的现行网关模型。有多个时按稳定模型标识选择第一个；只为旧 Agent 保留的历史模型不参与。成员以后仍可选模型并保存，已有会话的选择不变。

重启时先下载并校验新清单，再替换 DSH 进程。Agent 版本 ID 写入 DSH 会话；仍授权的历史版本可在重启后继续使用。若旧版本已撤权，不能通过加载该 preset 恢复执行；请新建会话。模型和 MCP 即时撤权；已下载的文本不能远程收回。

[部署和环境配置](../../README.md) · [实际验收与限制](../../docs/development-decisions.md)
