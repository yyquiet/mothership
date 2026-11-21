# 开发问题与决策

## 2026-11-22

| 问题 | 决策 |
| --- | --- |
| 源码导入会让后续功能提交难审阅 | 原样导入 Cluster 并单独提交；控制层骨架与功能计划也分别提交。V1 开发在 `codex/mothership-v1`。 |
| Cluster 的 HTTP 代理不会升级 WebSocket | 保留 Cluster 独立部署。转发使用显式受控入口，控制层仍负责组织、成员、浏览器会话与撤权。 |
| 机器上已有 FenixAgent 和 DSH 容器 | 使用独立的测试进程和临时库，不修改正在使用的容器、数据库及密钥。 |
| Elysia 的 WebSocket 适配会把部分文本帧解析成数字或 JSON | Cluster 的服务入口用 Bun 原始 WebSocket 转发；普通 HTTP 继续交给原 Elysia 应用。只暴露绑定沙盒端口，实时语义用本地节点测试，生产节点和 FRP 尚未验证。 |
