# 开发问题与决策

## 2026-11-22

| 问题 | 决策 |
| --- | --- |
| 源码导入会让后续功能提交难审阅 | 原样导入 Cluster 并单独提交；控制层骨架与功能计划也分别提交。V1 开发在 `codex/mothership-v1`。 |
| Cluster 的 HTTP 代理不会升级 WebSocket | 保留 Cluster 独立部署。转发使用显式受控入口，控制层仍负责组织、成员、浏览器会话与撤权。 |
| 机器上已有 FenixAgent 和 DSH 容器 | 使用独立的测试进程和临时库，不修改正在使用的容器、数据库及密钥。 |
| Elysia 的 WebSocket 适配会把部分文本帧解析成数字或 JSON | Cluster 的服务入口用 Bun 原始 WebSocket 转发；普通 HTTP 继续交给原 Elysia 应用。只暴露绑定沙盒端口，实时语义用本地节点测试，生产节点和 FRP 尚未验证。 |
| Better Auth 的组织插件不是本项目的完整授权模型 | Better Auth 管账号、密码和会话；组织、成员、邀请由 identity 包持有。邀请令牌只存哈希，消费与账号/成员创建在一个事务内。首期发出邀请后由管理员复制链接分享，无邮件服务依赖。 |
| 并发写入不能用 JavaScript Date 比较 PostgreSQL 的微秒时间戳 | 启动用状态与持久化的实例 ID 做原子比较。Cluster 结果不确定时只查同一 ID；暂不自动创建替代实例。停止保留数据只在明确验证持久存储后启用。 |
| OpenSandbox Server v0.3.0 strips browser Cookie and rewrites Host at its proxy | DSH remains on sandbox loopback. A narrow authenticated relay in the image exchanges the stock launch token and forwards HTTP and session frames; the platform holds the DSH cookie and sends it under an internal header. The browser receives its own per-workspace cookie. |
