# DSH 0.2.2-rc.5 解耦验收记录

本次对照 Git 基线 `426143a6`。仅交付 `0.2.2-rc.5`。使用 macOS arm64、Node 24.24.0、Bun 1.4.2、Docker Linux arm64、原生 Web 及独立 PostgreSQL 16、Redis 7、RustFS 测试环境。模型、账号和企业数据使用合成样本。没有读取原有工作台数据或操作现用部署。

**结论**　原生能力快照与改造前逐字节一致。云端与本地内置的独立导出资产一致，独立模板内各文件与 Git 基线逐字节一致。新版运行包增加装配定义，包摘要会变化。现有云端清单格式、签名协议、账号权限、会话、数据目录及业务 API 保持原约定。控制层镜像首次需要按当前目标重建。完整复演见[新增 DSH 版本流程](adding-a-dsh-version.md)。

## 实际执行结果

- `bun run lint`、`bun run typecheck` 和 `git diff --check` 通过。类型检查包括 UI、API 和国际化检查。最后调整服务端校验顺序后，重新构建并复核了服务镜像，定向复测 37 项通过。启动错配在中英文环境下均返回 `CONFIG_DSH_TARGET_MISMATCH`，不回显输入。
- `bun run test --timeout=30000` 在独立 PostgreSQL 上通过 1,944 项，失败 0 项，按条件跳过 25 项。补齐运行环境后，单独跑通其中 17 项。下表按场景汇总，重复执行的测试不重复计数。
- 原生 Docker 探针、签名启动器解包、真实云端运行包切换及回退、独立 Linux 安装和 Compose 启动通过。浏览器验证包括真实 180 秒重连截止、401 手动交接、品牌恢复和桌面及移动宽度。用例修正了恢复夹具缺少控制台来源、文档加载和视口切换期间的等待条件。
- 未执行其余 8 项可选集成，涉及外部 S3、预配置 RustFS 持久化、真实 LiteLLM、真实 Cluster 节点和知识库 Nginx。未在 Windows 实机、Linux x86_64 或用户生产环境验收。未对所有页面逐一人工覆盖语言、主题与视口的全部排列。其他 DSH 版本仅有选版夹具，没有真实适配结果。

### 可复核摘要

以下 SHA-256 取自空目录复演。签名运行包使用一次性密钥、序号 1 及测试发行编号 `review-1`，不用于分发。

| 产物 | SHA-256 |
| --- | --- |
| 改造前、原生生成及最终探针的能力清单 | `e6fe42dfd0c64d84eaeb6140a523697676c7af6225808677c81ccdd251d0fe20` |
| 服务镜像及单独构建的 `managed.tar.gz` | `40099b4686cd3994bb8b76fc8673c0b8648b74a5a60422076596fbd5fe066569` |
| 云端与本地 `app-export/standalone.json` | `d00d9dc0c97fc7ceecca8a4351a0988ecdcfb18e95a10c37149ae6a8df465aec` |
| 本地 `runtime.json.gz` | `74055e2dd55de0a72bbe3d23aa6f9596b859e81fb0d8180b76473620e9eaea45` |

## 行为检查

| 编号 | 结果和验证入口 |
| --- | --- |
| A01 | `deployment-target.test.mjs` 核对云端外观和资源的全部开关组合、旧格式及内置定义、空控制台地址、半份凭据拒绝、顺序和标记。`cloud-release-build.test.mjs` 核对真实打包，`runtime-package.test.mjs` 覆盖旧包和签名包 |
| A02 | `native-recovery-adapter.test.mjs`、资源状态和投稿会话用例验证换代、迟到结果和清理，原生浏览器验证成员重启和原页面恢复 |
| A03 | `runtime-workbench-recovery.mjs` 验证 401 后手动重连、原路径、真实截止及聚焦不重置。`workbench-reconnect.browser.mjs` 覆盖账号、组织、实例和弹窗拒绝 |
| A04 | `runtime-model-capabilities.mjs`、`runtime-gateway-errors.mjs`、`runtime-hot-sync.mjs` 及重试模式使用真实 DSH 和模拟模型，验证图片、上下文、热变更及重试 |
| A05 | `runtime-scoped-resources.mjs` 验证 Agent、同名 Skill、MCP、知识库工具隔离及模型继承。热同步探针验证撤权、恢复和依赖变化 |
| A06 | 资源浏览器正常和关闭外观两种探针通过。`resource-viewer.test.ts` 包括慢请求、撤权和实例替换 |
| A07 | 原生插件管理器及 `runtime-plugin-recovery.mjs` 覆盖安装失败、核对回执、重试和恢复。RustFS 实测授权、激活和撤权 |
| A08 | `runtime-plugin-market.mjs` 两种模式与 `submission-visibility.browser.mjs` 覆盖作者权限、投稿、抽屉、撤回、滚动恢复。真实存储验证冻结字节和拒绝已变化的来源 |
| A09 | `app-export.browser.mjs` 验证权限、移动布局、即时切换语言、确认和重试。RustFS 验证授权下载，合同助手探针验证原生及容器独立运行 |
| A10 | `runtime-appearance.mjs`、`cloud-dsh-menu.browser.mjs`、语言同步及真实恢复探针覆盖启停、品牌、菜单、主题、重启和移动端 |
| A11 | `runtime-websocket-relay.mjs`、网关与直连测试覆盖来源、会话、长连接、撤权和失效实例。真实 Redis 验证重启恢复及本地绑定 |
| A12 | `cloud-update.integration.test.ts` 实测同一沙盒更新、离线回退和恢复。本地原生测试覆盖未签名包、管理入口、签名更新和失败回退 |
| A13 | `native-cli.test.mjs` 以临时包模拟入口移动和非法路径。`runtime-native.mjs` 使用真实签名制品验证启动、就绪、父进程断开与释放端口。监督进程测试覆盖多实例及重试 |

## 原生依赖的处理与移除条件

下表路径相对 [DSH 镜像源码](../../packages/dsh-integration/image/)，本地路径相对[启动器源码](../../packages/local-workbench-launcher/src/)。已隔离表示原生依赖仍存在，变动时从所列模块开始复核。每次删除依赖还需满足对应场景通过、旧制品可用、生产路径已无旧调用。

| 编号 | 状态和源码位置 | 行为与移除条件 |
| --- | --- | --- |
| L4-01 | 已隔离 · `workbench/connection.mjs`、`workbench/recovery.mjs` | A02、A03。原生可控制重试、鉴权终止、换代及订阅清理后，移除连接方法替换 |
| L4-02 | 已隔离 · `build/managed-directory.mjs`、`Dockerfile` | A04。当前取安装树内的模型解析器源码。改用公开入口且默认值、能力和旧清单一致后移除内部路径 |
| L4-03 | 已隔离 · `model-runtime.mjs`、`gateway-errors.mjs` | A04。原生提供等价模型元数据、流错误与取消钩子后分别移除双层代理 |
| L4-04 | 部分移除 · 本地 `supervisor/native-cli.mjs`、`native-entry.mjs` | A13。固定文件路径已改为读取安装包 `bin.dsh`。仍依赖 `runCli` 和 IPC，待公开命令可等价监督并清理子进程时替换 |
| L3-01 | 已隔离 · `resources/client.mjs`、`plugins/client.mjs`、`app-export/client.mjs` | A02。公开订阅能区分断线、换代和迟到响应后移除快照处理 |
| L3-02 | 已隔离 · `plugins/submission-sidebar.mjs`、`plugins/host.mjs` | A05、A08。可直接读取可信会话和 Agent 预设时移除投影 |
| L3-03 | 已隔离 · `plugins/submission-chat.mjs` | A02、A08。原生提供稳定聊天事件及回执定位后取消事件推断 |
| L3-04 | 已隔离 · `resources/model-failure.mjs` | A04、A06。公开错误渲染器提供同等翻译、重试和卸载恢复后取消节点适配 |
| L3-05 | 已隔离 · `plugins/install-host.mjs`、`plugin-installer.mjs` | A07、A12。原生回执能确认安装代次、运行状态和待重启结果后移除状态推断 |
| L3-06 | 已隔离 · `plugin-packager.mjs`、`app-export/sources.mjs` | A07 至 A09。原生接口能证明安装实例、来源及文件身份后逐项移除布局假设 |
| L3-07 | 已隔离 · `resource-runtime.mjs`、`scoped-resources.mjs` | A05。上游支持同 ID 换代、旧会话租约及异步回收后替换内部状态探测 |
| L3-08 | 已隔离 · `plugins/rpc.mjs`、`app-export/host.mjs` | A07 至 A09。公开服务调用完整支持类型、错误和旧客户端后移除 Typert 编码依赖 |
| L3-09 | 已隔离 · `gateway-default.mjs`、`workbench/language.mjs` | A04、A10。公开设置服务可保持个人偏好、即时双向同步后替代现有读写 |
| L3-10 | 已隔离 · `appearance/client.mjs`、`appearance/palette.mjs`、`plugins/submission-sidebar.mjs` | A08、A10。稳定插槽和关闭钩子支持折叠、浮层及恢复原状态后移除 DOM 与时序补偿 |
| L3-11 | 已隔离 · `managed-overlay.mjs`、`web-session.mjs`、`relay.mjs`、本地 `supervisor/runtime.mjs` | A01、A11 至 A13。原生提供稳定启动、就绪、认证和传输接口后逐项替换解析逻辑 |

## 部署检查与复演结果

| 编号 | 检查与结论 |
| --- | --- |
| D01 | 临时目标目录验证默认值、显式指定和无效默认值。真实 `scripts/stack init` 与 `configure` 保留显式配置，Compose 配置校验通过 |
| D02 | 测试夹具改变默认值，已固定的原值保持不变。另用无记录配置读取真实本地底座，成功固定原版本。随后请求切换版本被拒绝，记录未改变。无法识别的夹具在构建前停止 |
| D03 | 临时目录移除中间版本，共用入口和独立入口仍能分别执行。缺失入口、撤下版本与已有选择冲突均拒绝。没有其他真实 DSH 版本 |
| D04 | 真实底座通过 `scripts/verify-dsh-image`。替换服务镜像挂载的独立模板后检查失败。错版心跳不能发布就绪或直连端口，新启动器提供中英提示 |
| D05 | 原生生成及最终能力清单经比对一致。`native-loader.test.ts`、`manifest.test.ts` 及原生安装探针验证模块、提供方、依赖和版本约束 |
| D06 | 从空目录依锁安装，分别构建服务、运行包和本地发行，校验实际模板。用空对象替换本地注入描述，得到 `LAUNCHER_RELEASE_MANAGED_TREE_INVALID`。恢复后重新构建并比对运行包通过 |

## 补充验证命令

在[新增版本手册](adding-a-dsh-version.md)设置的工作目录及环境中执行。`MOTHERSHIP_TEST_DATABASE_URL` 和 `MOTHERSHIP_TEST_REDIS_URL` 必须指向专用实例。RustFS 用例自行创建隔离项目。云端切换测试要求容器可以通过 `host.docker.internal` 访问测试服务。

```sh
MOTHERSHIP_LOCAL_WORKBENCH_TEST_NODE="$(command -v node)" bun test app/server/__tests__/local-workbench-native.test.ts --timeout=180000
CLOUD_DSH_TEST_IMAGE="$TAG:cloud-base" CLOUD_DSH_TEST_RELEASE_DIR="$OUT/cloud" bun test app/server/workbench/__tests__/cloud-update.integration.test.ts --timeout=180000
MOTHERSHIP_TEST_DSH_SLOW_HTTP=1 bun test app/server/workbench/__tests__/resource-viewer.test.ts app/server/workbench/__tests__/redis-session.test.ts --timeout=180000
MOTHERSHIP_TEST_RUSTFS_BOOTSTRAP=1 bun test app/server/__tests__/{app-export-delivery,plugin-lifecycle,plugin-uploads,plugin-reconciliation,plugins,rustfs-bootstrap}.test.ts --timeout=180000
```

在一个终端运行 `PORT=42875 bun packages/dsh-integration/__tests__/plugin-market-ui.preview.ts`。在另一终端从仓库根目录执行以下命令，完成后关闭预览进程。

```sh
export PORT=42875
bun packages/dsh-integration/__tests__/app-export.browser.mjs
bun packages/dsh-integration/__tests__/submission-visibility.browser.mjs
bun packages/dsh-integration/__tests__/cloud-dsh-menu.browser.mjs
bun app/web/src/__tests__/workbench-reconnect.browser.mjs
```
