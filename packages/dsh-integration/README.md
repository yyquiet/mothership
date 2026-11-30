# DSH 工作台镜像

默认镜像 `mothership-dsh:0.1.0` 使用原生 DSH Web 0.2.2-rc.5。DSH 在沙盒内监听 loopback，3080 由认证中继监听。中继持有 DSH 启动令牌和内部 Web 会话；浏览器只获得 Mothership 工作台会话。OpenSandbox 创建时使用显式命令 `["node","/opt/mothership/bootstrap.mjs"]`。

```sh
docker build -t mothership-dsh:0.1.0 -f packages/dsh-integration/image/Dockerfile .
docker run --rm --entrypoint node \
  -v "$PWD/packages/dsh-integration/__tests__/runtime-hot-sync.mjs:/probe.mjs:ro" \
  mothership-dsh:0.1.0 /probe.mjs
docker run --rm --user 1000:1000 --entrypoint node \
  -v "$PWD/packages/dsh-integration/__tests__/runtime-scoped-resources.mjs:/probe.mjs:ro" \
  mothership-dsh:0.1.0 /probe.mjs
docker run --rm --network none --user 1000:1000 --entrypoint node \
  -v "$PWD/packages/dsh-integration/__tests__/runtime-subprocess.mjs:/probe.mjs:ro" \
  mothership-dsh:0.1.0 /probe.mjs
```

可信启动程序从 root 进入，仅初始化 /data 和其直接子目录 home、workspace、agents，拒绝符号链接。不递归修改成员文件。随后清空附加组，切换到 UID/GID 1000，再启动 relay 与 DSH。维护清理使用部署者配置的 DSH_IMAGE。

将镜像发布到 Cluster 节点可读的仓库，并以 digest 配置 `DSH_IMAGE`。DSH_ALLOWED_IMAGES 可用逗号列出具备相同启动约定的可信镜像，默认仅 DSH_IMAGE。历史工作台应先备份并迁移数据，再重建实例。无企业配置时仍加载外观插件，不启动企业资源同步。

外观插件 `@mothership/dsh-appearance` 从 `@mothership/ui` 的公开主题和品牌数据构建，经 DSH 原生客户端模块加载。主题服务覆盖配色和基础几何，具名插槽替换侧栏及首页标识，`data-slot` 限定侧栏文字与交互色；不修改 DSH 包文件，不另建会话界面，不移动原生折叠按钮。浅色使用暖白主区、白色面板；深色复用控制台的炭灰主区、灰色面板和输入区，侧栏均保持深绿。浏览器沿用 DSH 保存的浅色、深色或系统偏好，原生代码和终端维持对应模式的专用配色。卸载插件撤回颜色覆盖、局部样式、品牌和 favicon。首屏通过官方 `webserver/index-inject` 扩展事件衔接主题及加载屏，控制层网关不改写 HTML。

控制层为新建工作台传入公开的 `MOTHERSHIP_CONSOLE_URL`，用于「返回控制台」链接；不传内部 API 地址或凭据。旧工作台在重建前可能没有返回链接。构建必须使用仓库根上下文，以免共享主题和镜像外观产生分叉。只重启旧镜像不会获得新插件；需重建、导入新镜像并按工作台维护流程安排实例重建。

需要回退原生外观时，在镜像或沙盒环境设置 `MOTHERSHIP_DSH_APPEARANCE=false` 后重启 DSH；企业资源同步不受影响。这个变量属于沙盒运行环境，不是控制层进程的自动透传变量。升级 DSH 后运行原生启动探针，再检查桌面、手机、设置浮层、明暗切换及卸载恢复：

```sh
docker run --rm --entrypoint node \
  -v "$PWD/packages/dsh-integration/__tests__/runtime-appearance.mjs:/probe.mjs:ro" \
  mothership-dsh:0.1.0 /probe.mjs
docker run --rm --entrypoint node \
  -v "$PWD/packages/dsh-integration/__tests__/runtime-appearance.mjs:/probe.mjs:ro" \
  mothership-dsh:0.1.0 /probe.mjs --disabled
```

配置企业资源后，沙盒通过成员授权清单增量同步模型、Skill、MCP、知识库和 Agent，默认每 5 秒检查一次。镜像的 `MOTHERSHIP_SYNC_INTERVAL_MS` 可设为 1000–60000。新 Agent 的 Skill、MCP、知识工具就绪后才可选，选中 Agent 不覆盖当前模型；单个资源失败会重试，诊断保持「待同步」。控制层临时不可用时保留已加载配置，诊断显示「未知」。刷新 DSH 页面可取得最新预设目录。

知识库清单行带 `kind: knowledge`，通过独立的 `/api/runtime/knowledge/:versionId` 只读 MCP 调用。定制 Agent 的 `knowledge` 固定绑定版本，和普通 MCP 分开校验；未选中的库不会进入它的系统资源作用域。上游 API Key、原生库 ID 和管理凭据不写入清单。启用此能力需重建匹配源码的适配镜像，已有实例不会因控制层升级自动换镜像。

企业模型清单为当前工作台自动下发代理凭据，服务端映射到真实的 LiteLLM 受限虚拟 Key，仅能访问本账号、本组织和当前工作台已授权的模型；共享同一平台账号的费用预算。原生 LiteLLM Key 只保存在服务端，沙盒凭据不能直连 LiteLLM 绕过权限及计费归属校验。模型调用仍经控制层核验当前成员和工作台状态，再转给 LiteLLM。暂停、撤权或轮换后旧 Key 失效，个人第三方模型配置保持原生行为。供应商密钥和网关主密钥不进入沙盒；更新此能力需重建并导入 DSH 镜像，已有工作台在安排重启后加载新适配。

模型复用 DSH 的 pi-ai 适配器，构建时从固定发行版随包的源码打包模型配置解析器；升级 DSH 时运行上述真实镜像测试。Skill 原始文件按版本下载和校验摘要，安装到独立于个人设置的目录；同名不同版本各有目录。定制 Agent 的作用域只挂载发布时固定的系统 Skill/MCP，普通和个人预设加载当前直接授权目录，个人资源维持原生设置。预设声明只传版本 ID，运行插件从进程环境读取平台连接凭据，不把 bearer 序列化到浏览器。MCP 冷启动允许 75 秒，覆盖平台工具沙盒启动与握手预算。工作台以原生设置保存首个可用网关默认模型，并替换失效的企业默认模型；个人模型、仍可用的默认模型，以及既有会话记录的模型选择都保留。

会话已绑定的 Agent 指令不会随发布改写。仍获授权的历史版本保留在选择器中；撤权后无法再用对应预设新建或恢复会话。服务端继续直接校验模型、MCP 调用权限。已经进入会话或被复制的文本无法远程收回。

[部署、环境配置与运行约束](../../docs/operations/deployment.md)

托管模型适配保留原生 QUOTA、AUTH 和 RATE_LIMIT 分类，仅将平台权限业务码显示为对应中文提示；普通 stream 与 prepared call 使用同一包装。真实适配回归：

```sh
docker run --rm --network none --entrypoint node \
  -v "$PWD/packages/dsh-integration/__tests__:/opt/mothership/probe:ro" \
  mothership-dsh:0.1.0 /opt/mothership/probe/runtime-gateway-errors.mjs
```
