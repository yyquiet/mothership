# DSH 工作台镜像

默认镜像使用原生 DSH Web 0.2.2-rc.5。构建：

```sh
docker build -t mothership-dsh:dev packages/dsh-integration/image
```

部署时把镜像发布到 Cluster 节点可读的镜像仓库，并以 digest 配置 `DSH_IMAGE`。镜像内的 DSH 只监听 loopback，3080 由认证中继监听。Cluster 允许转发工作台中继，本身不能替代 Mothership 的用户授权。工作台使用独立的通配域名与 TLS，反向代理保留该域名的 Host 并支持 WebSocket。独立镜像测试已通过启动令牌交换、原生 HTML、`/api/remote.mux` 握手；部署尚需验证 Cluster 节点和 FRP 的完整传输。
