# DSH 工作台镜像

新部署的默认底座 `mothership-dsh:cloud-base-1` 使用原生 DSH Web 0.2.2-rc.5。DSH 在沙盒内监听 loopback，3080 由常驻 Bootstrap 监听。中继持有 DSH 启动令牌和内部 Web 会话；浏览器只获得 Mothership 工作台会话。OpenSandbox 创建时使用显式命令 `["node", "--disable-sigusr1", "/opt/mothership/bootstrap.mjs"]`。

控制层镜像携带完整运行包。Bootstrap 负责鉴权、诊断、切换和故障恢复，独立安装器按实例签名下载、校验制品并持久化版本选择。Relay、启动逻辑、受管扩展和临时 patch 装配一同更新。用户在「我的工作台」或 DSH 用户菜单确认后短暂断连，Relay 和原生 DSH 就绪才提交，失败可离线回退。容器、挂载与工具保持不变。首次更换底座及排障见[运行包发布](../../docs/operations/deployment.md#发布云端-dsh-运行包)。

[控制台扩展](../../docs/arch/console-extensions.md)由控制层安装，工作台通过 `/api/v1/workbench/appearance` 读取公开品牌。受管资源浏览器和清单用 `X-Mothership-Extension-Resources: 1` 声明兼容只读扩展资源。对话使用原生 MCP，Agent 携带固定版本身份。未升级的客户端只收到可识别的资源和 Agent。原生插件投稿依旧使用 [DSH 开发 Skill](image/skills/mothership-plugin-development/SKILL.md)。

云端和本地启动器复用 `@mothership/dsh-integration/runtime-update`，由各自安装器负责制品校验、缓存和持久化。云端镜像和签名启动器都将该模块放在固定底座中。本地发行和旧设备迁移见[本地原生工作台接入](../../docs/operations/deployment.md#本地原生工作台接入)。

源码开发时如需使用新底座，构建输出到一个新的目录，然后以绝对路径配置控制层的本地制品目录。生产控制层镜像自动包含同一构建阶段的制品。

```sh
./scripts/stack build-dsh-release data/cloud-dsh-release
MOTHERSHIP_DSH_RELEASE_DIR="$PWD/data/cloud-dsh-release" ./scripts/dev
```

工作台网关、Cluster 和中继的 WebSocket 单条消息及发送排队阈值统一为 100 MiB，与原生 DSH 使用的 ws 默认消息预算一致。阈值按连接按需占用内存，不预分配；Bun 的发送排队量可能达到阈值加一条消息。超过消息或排队边界仍会断开连接，历史分页继续使用原生规则。更新中继只需发布运行包。

启用外观插件且配置控制台地址时，工作台管理插件通过原生 Connection 的公开生命周期接口管理连接恢复，不修改 DSH 源码。失败后依次等待 2、4、8、15 秒，此后每 15 秒重试；从首次断线起最多 180 秒，检查与握手各最多 5 秒。离线或页面隐藏时暂停主动尝试，但不延长截止时间；工作台鉴权 401 或到期后停止自动恢复，联网、聚焦不重置上限。自动恢复仅重新建立原生连接和读取状态，不重放写操作。

侧栏在鉴权失效、重试到期或自动恢复无法继续后提供「重新连接」，正常连接和自动恢复期间隐藏手动恢复按钮；企业插件、资源页的访问失效提示使用同一恢复入口。显式操作经过控制台，用当前登录校验原账号、组织和工作台，再签发新凭证并返回原生页面原路径。交接时仅将公开目标提示保存在当前工作台标签的 sessionStorage，连接检查成功后更新提示。提示包含访问方式，本机直连使用 `local`，中转使用 `relay`，旧版未标注方式时按中转处理。本机重连还要匹配原实例，无法直连时由成员在控制台主动选择普通「打开」。这些提示不授予权限，读取不到目标时侧栏提供「返回控制台」让成员重新确认。登录过期先登录，账号不符或权限撤销时拒绝交接。云端和本地中转会话固定有效 12 小时。启用[工作台会话 Redis](../../docs/operations/deployment.md#workbench-session-redis) 后，控制层重启时原页面可用原 Cookie 重连。未启用时需重签。本机直连许可仍随网关进程失效。恢复流程不会自动启动或重建沙盒。未配置控制台地址或关闭外观插件时保留原生连接行为。

需要重启才能生效的插件安装后，成员可在 DSH 侧栏底部点击用户名，再选「重启 DSH」，确认后重启自己当前沙盒中的 DSH 进程。进行中的任务会中断，沙盒、工作台文件和已安装插件保留。网关核验当前成员与实例绑定，等待中继就绪后，浏览器刷新原页面以加载客户端插件。企业插件有待核对的操作时，可回到插件详情点「核对重启结果」。已有工作台需加载包含新外观插件的镜像，配合更新后的工作台网关使用。

本机使用 Colima 时，构建产物须放在虚拟机能读取的目录，例如仓库下被忽略的 `data/`。启动探针前核对挂载后的 `appearance/client.js` 和 `workbench/client.js` 是否存在。虚拟机内的 `/tmp` 可能与宿主机分开。云端更新集成测试使用 `CLOUD_DSH_TEST_IMAGE` 与 `CLOUD_DSH_TEST_RELEASE_DIR`，若容器不能解析宿主别名，可在单次测试中把 `CLOUD_DSH_TEST_HOST_IP` 设为已核实的虚拟机宿主地址。该覆盖只用于测试容器。

下列离线测试使用 `probes` 目标构建的探针镜像，仅用于测试。已有本地 `mothership-dsh:0.1.0` 探针镜像时，恢复探针通过只读挂载新插件和独立工作台验证原生连接，默认包含真实的 180 秒等待；控制台探针验证账号切换、原目标拒绝和登录后返回。产物与截图路径均可自行指定。

```sh
bun packages/dsh-integration/image/appearance/build.mjs /tmp/mothership-dsh-recovery/appearance
bun packages/dsh-integration/image/workbench/build.mjs /tmp/mothership-dsh-recovery/workbench
bun run --cwd app build:web
bun packages/dsh-integration/__tests__/runtime-workbench-recovery.mjs /tmp/mothership-dsh-recovery /tmp/mothership-dsh-recovery/screenshots
bun app/web/src/__tests__/workbench-reconnect.browser.mjs
```

```sh
docker build --target probes -t mothership-dsh:0.1.0 -f packages/dsh-integration/image/Dockerfile .
docker run --rm --entrypoint node \
  -v "$PWD/packages/dsh-integration/__tests__/runtime-hot-sync.mjs:/probe.mjs:ro" \
  mothership-dsh:0.1.0 /probe.mjs
docker run --rm --user 1000:1000 --entrypoint node \
  -v "$PWD/packages/dsh-integration/__tests__:/probe:ro" \
  mothership-dsh:0.1.0 /probe/runtime-scoped-resources.mjs
docker run --rm --network none --user 1000:1000 --entrypoint node \
  -v "$PWD/packages/dsh-integration/__tests__/runtime-subprocess.mjs:/probe.mjs:ro" \
  mothership-dsh:0.1.0 /probe.mjs
docker run --rm --entrypoint node \
  -v "$PWD/packages/dsh-integration/__tests__/runtime-websocket-relay.mjs:/probe.mjs:ro" \
  mothership-dsh:0.1.0 /probe.mjs
```

可信启动程序从 root 进入，仅初始化 /data 和其直接子目录 home、workspace、agents，拒绝符号链接。不递归修改成员文件。随后清空附加组，切换到 UID/GID 1000，由 Bootstrap 启动独立运行包进程组。维护清理使用部署者配置的 DSH_IMAGE。

将镜像发布到 Cluster 节点可读的仓库，并以 digest 配置 `DSH_IMAGE`。DSH_ALLOWED_IMAGES 可用逗号列出具备相同启动约定的可信镜像，默认仅 DSH_IMAGE。历史工作台应先备份并迁移数据，再重建实例。无企业配置时仍加载外观插件，不启动企业资源同步。

## 托管模型参数

模型能力从已启用的活动配置投影到运行清单，未启用的候选不会影响工作台。`supportsImages: true` 映射为原生模型的 `input: ["text", "image"]`，false 或旧清单缺省映射为 `["text"]`；不根据模型名称推断。清单拒绝非布尔值。能力变化沿用资源轮询热替换适配器，不替换模型路由 ID 或当前选择。

| 平台参数 | 映射位置 |
| --- | --- |
| `contextWindow` | 运行清单及原生模型的上下文容量 |
| `supportsImages` | 运行清单及原生模型的输入模态，供附件与 `read_image` 检查 |
| `protocol`、`baseURL`、上游 `model` | LiteLLM 上游路由；DSH 使用稳定网关标识及受控 OpenAI 兼容入口 |
| 输入、输出及缓存读写价格 | LiteLLM 计价；固定 DSH 版本不消费模型价格配置 |
| `supportsTools` | LiteLLM 能力声明与平台工具调用测试；固定 DSH 版本没有对应的模型能力字段 |

上游地址、供应商模型 ID 和供应商凭据不进入运行清单。平台未配置输出上限或推理档位，不按模型名称推断这些参数。

企业模型通过 DSH 原生 `llm-retry` 在同一个 Agent 步骤内最多重试 10 次。DSH 进程仍在运行时，断流、超时、服务端错误、限流和空响应沿用原生判定。默认退避约为 0.5、1、2、4、8 秒，随后每次最多 10 秒，累计约一分钟。实际时间受随机抖动、请求耗时和服务端重试提示影响。鉴权失败、权限拒绝、额度耗尽和主动取消不自动重试。个人模型保留原策略。

重试会重新请求当前步骤，已返回的工具结果保留在上下文中。中断的部分输出可能重新生成，已处理的请求也可能产生费用。浏览器重连和控制层停机时限独立于该策略。已有工作台需更新运行包后生效，更新时先等当前任务结束。

```sh
docker run --rm --network none --entrypoint node \
  -v "$PWD/packages/dsh-integration/__tests__/runtime-model-capabilities.mjs:/probe.mjs:ro" \
  mothership-dsh:0.1.0 /probe.mjs
```

该探针使用真实原生适配器核对重试策略、图片/纯文本声明、旧清单缺省和上下文。上文 `runtime-hot-sync.mjs` 另通过真实 `read_image` 和附件服务验证图片进入模型请求、能力热开启和热关闭，模型上游为容器内受控服务。在该命令的 `/probe.mjs` 后追加 `--retry`，可模拟工具返回后模型断流、控制层连续 32 秒返回 503，验证原轮次自动完成且工具仅调用一次。

## 原生插件管理兼容探针

镜像固定 DSH `0.2.2-rc.5` 和 pnpm `11.28.5`，版本与上游标签一致。原生 Plugin Manager 即使安装本地 tarball 也直接从 `PATH` 调用 pnpm。 [DSH 发行标签的 package.json](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.5/package.json)

在独立 Docker 内部网络运行探针。`--network none` 只有 loopback，relay 会因缺少非 loopback IPv4 无法启动。内部网络保留容器 IPv4，探针检查无 IPv4 和 IPv6 默认路由，并确认系统拒绝到网络外的 IPv4 连接。所有插件操作使用临时 `DSH_HOME` 下的原生 `web` profile，无需模型或网关凭据。

```sh
docker build --target probes -t mothership-dsh:plugins-compat -f packages/dsh-integration/image/Dockerfile . && (
  network="mothership-dsh-plugins-compat-$$"
  docker network create --internal "$network" >/dev/null || exit
  trap 'docker network rm "$network" >/dev/null' EXIT
  docker run --rm --user 1000:1000 --cap-drop ALL --network "$network" --dns 127.0.0.1 --entrypoint node \
    -v "$PWD/packages/dsh-integration/__tests__:/probe:ro" \
    mothership-dsh:plugins-compat /probe/runtime-plugin-manager.mjs
)
```

本地无脚本 tarball 同时使用宿主提供的 DSH peer 和 `bundledDependencies` 声明的独立依赖。Host RPC 调用该随包依赖，返回值用于验证离线安装后的实际加载。安装与启停通过下表的原生 RPC 执行。具名参数放在 `payload.args` 中，表中的 `name` 是包名，`version` 是提交安装的确切版本。

| 操作 | RPC 方法 | 具名参数 | 探针所见成功结果 |
| --- | --- | --- | --- |
| 查询 | `pluginManager/listBundles` | `{}` | 直接返回 bundle 数组，按 `name` 查询其 `installed`、`enabled`、`version`。 |
| 安装并启用 | `pluginManager/installBundle` | `{ spec, options: { expected: { name, version } } }` | `application: 'applied'`、`changed: true`、`stage: 'enable'`、`target: name`、`enabled: true`，以及 `bundle: name`、`version`、`packageResult.exitCode: 0`。 |
| 安装并保持关闭 | `pluginManager/installBundle` | `{ spec, options: { enabled: false, expected: { name, version } } }` | `application: 'applied'`、`changed: true`、`stage: 'enable'`、`target: name`、`enabled: false`，以及 `bundle: name`、`version`、`packageResult.exitCode: 0`。列表显示已安装且关闭。 |
| 启用或停用 | `pluginManager/setBundleEnabled` | `{ name, enabled }` | `application: 'applied'`、`changed: true`、`stage: 'enable'`、`target: name`，`enabled` 回显请求值。 |

企业插件检查器必须显式接收 `@mothership/dsh-integration/plugin-compatibility` 导出的镜像数据。受管镜像使用 Node 24.23.0。目录记录 Node 内置模块、原生 web profile 的 Host peer 版本和逐个验证的 ESM、CJS、patch 入口，以及浏览器的启动图模块与静态 seed。升级镜像时从正常启动的原生 web profile 重新导出。`__tests__/plugin-image-catalog.mjs` 通过固定镜像内公开的 `loadProfile` 和 `createRuntimeResolution`、目标 Node 的实际解析结果、原生 HTML 启动图及已构建前端的静态模块表生成数据。通配导出只对已核实的具体运行入口开放。目录中的 profile 行按组合顺序记录 ID、模块名、上级和组标记，普通行的有效启用状态来自同一临时实例的原生 `pluginInventory/list`。Mothership 增加管理行时同步更新保留 ID。

正常部署的 `scripts/stack up` 对构建和复用的镜像都运行 `scripts/verify-dsh-image IMAGE`。探针以实际镜像 ID 启动独立工作台，与当前控制层仓库中的目录比对；有效启用状态和客户端启动图包含统一受管启动 patch 的结果。差异会中止节点导入。单独构建镜像时也运行此命令。

在前面创建的独立内部网络上，用以下命令重建目录并与仓库记录比较。生成文件不含工作台凭据。

```sh
docker run --rm --user 1000:1000 --cap-drop ALL --network "$network" --dns 127.0.0.1 --entrypoint node \
  -v "$PWD/packages/dsh-integration/__tests__:/probe:ro" mothership-dsh:plugins-compat \
  --experimental-import-meta-resolve /probe/runtime-plugin-manager.mjs --catalog > /tmp/mothership-plugin-image-catalog.json
cmp /tmp/mothership-plugin-image-catalog.json packages/dsh-integration/plugin-image-catalog.json
```

原生探针还会用镜像自带的 decoration 和 MCP 模板进行离线安装，验证 web 启动图及 MCP 工具枚举。增加 `--browser-probe` 后，探针会等待真实 Chrome。使用 `--name mothership-plugins-browser` 启动该临时容器，看到 READY 后，在仓库根目录执行 `node packages/dsh-integration/__tests__/verify-plugin-browser.mjs mothership-plugins-browser`。宿主需安装 agent-browser 和 Chrome，临时转发占用 127.0.0.1:3081，以匹配原生会话凭据绑定的地址。验证程序读取专属临时会话，在页面检查异步分块网络请求与自动 JSX 运行时返回的文本，随后关闭浏览器与转发。

安装版本与 `expected.version` 不符时，回执为 `application: 'failed'`，`error.code` 为 `unexpected-package`。在新 profile 中安装带未批准 `postinstall` 的包时，回执为 `application: 'failed'`，`packageResult.kind` 为 `build-blocked`，脚本未执行。

探针在收到停用的 `applied` 回执后，检查同一进程的 Host Remote 已撤销、新页面的 Client 启动图已移除条目，以及重启后列表仍为关闭。

固定版本的浏览器扩展槽是 `plugins.tab` 和 `plugins.detail.actions`。前者提供 `install`、`update` 和 `openPackage`，后者接收 `subject`，可按 bundle、row 或官方 item 决定是否渲染。另用真实浏览器验证了夹具标签页与详情动作，原生停用后两者从当前页面撤销。

## 企业插件目录

受管工作台通过 `mothership-plugin-market` 行加载 `@mothership/dsh-plugins`。「企业插件」「我的投稿」属于原生插件页的 `plugins.tab`。目录支持搜索、精确版本详情、更新说明和下架记录。作者可查看和撤回本人的待审投稿。客户端使用 DSH 提供的 React 与渲染器，深浅色跟随原生主题。撤销扩展时，DSH 注销插槽并移除局部样式。

浏览器从 `/api/v1/workbench/plugins` 读取服务端授权后的版本和本工作台最近安装回报。首次成功读取会固定网关返回的 `x-mothership-plugin-binding`。后续请求携带相同值；在同一域名重新交接至其他账号、成员或实例后，网关在分发前拒绝旧页面请求。工作台仍按原始登录会话独立验权。

`image/plugins/client.mjs` 的 `registerMarket(ctx, { AuthorForm, actions })` 显式装配可选作者组件与受管操作。安装确认复核精确版本，再以资源 ID、版本 ID、摘要和操作 ID 调用 `actions.install`。受管 bundle 详情通过 `plugins.detail.actions` 将原生包引用交给 `actions.resolveManaged`，有本地账本匹配时才显示状态和可选的 `actions.Controls`。账本已确认没有匹配时返回 null；读取失败应 reject，身份拒绝携带 401/403。原生详情保留失败重试，并独立显示平台策略和运行观察。确认框从工作台回报、授权历史与制品清单展示旧版本、目标版本和随包依赖。原始交接失效时清空视图，单个精确版本已不可用时只移除该版本。当前镜像装配原生作者表单、打包与安装 Host 及受管操作。

原生详情操作区只增加一个「企业插件」标签，日常启停与卸载使用 DSH 自带操作，不重复渲染企业开关。鼠标悬停、键盘回车或触屏点击标签时，浏览器顶层浮窗分行展示授权、开关、组件运行和使用方；浮窗支持 Escape、点击外部关闭及窄屏换行。读取失败的重试、原操作核对和撤权后重新授权所需的「确认恢复使用」仅在浮窗内按状态出现，保留原有恢复协议。

标签在 Host 首次确认当前包为企业受管后才显示；首次等待、读取失败及个人插件均不显示占位标签。首次查询失败时在可见且在线的工作台静默重试。已确认受管后的后台读取失败仍保留浮窗内的重试入口；切换插件或工作台身份时重新判断。

企业插件卡片按宽高 5:3 展示，窄屏保留 260px 最小高度以容纳操作。描述最多两行，过长省略；底部版本、安装回报和操作对齐。查看详情仍读取并展示完整描述，不截断存储内容。

切回浏览器标签页后，「我的投稿」和「企业插件」重新读取列表和选中的详情，恢复阅读位置。待审投稿已撤回或访问权限已失效时关闭详情。安装和撤回仍须由成员明确确认。

目录的「已安装 / 未安装」只按原生 `listBundles` 中同包名且 `installed: true` 的根包判断，不依赖企业安装回报。Host 的 `inventory` 返回本地包名、实际版本、开关、组件运行状态和共享组件的其他使用方，不公开来源路径；目录在可见时每 5 秒刷新，本地卸载后同步显示未安装。组件已存在不代表包含它的新 Bundle 已安装。已有个人或开发安装显示本地版本并引导到「已安装」管理，不自动接管或覆盖；企业更新须匹配当前 Host 观察和本地清单中的安装实例标识，原生重装会使旧观察失效。原生读取失败显示待确认，不当作未安装。已关闭的根包若仍有其他启用 Bundle 使用相同活跃组件，显示「本插件已关闭 · 组件由其他插件使用中」并列出使用方；没有确认其他使用方时保留「已关闭，组件仍在运行」的真实观察。

当前发布版本按 SemVer 高于本地企业安装版本时，卡片显示「有新版本」，卡片和详情均可「升级到」目标版本。工作台分别核对安装来源和组件运行状态。企业安装记录读取失败会提示并自动重试，待重启或有未完成操作时先核对原操作。

如果原生安装目录重建后指纹发生变化，但工作台账本、包名、版本与未失效的企业归档来源仍匹配，成员可在确认框明确同意替换当前安装。Host 将确认绑定到当前安装实例和目标版本，校验新旧归档并复核新版授权后再替换。确认前不恢复受管身份，来源不符、已卸载后复用的归档或再次变化的安装实例均不能沿用该确认。

投稿选择器中，已安装项目使用原生 Plugin Manager 的多语言 `meta.title`，通过同一个 Client locale 服务解析，与原生已安装插件名称一致，包名显示在副标题。来源标题跟随当前语言；三步投稿先选择历史信息或填写展示名称，因此选源和切换语言不会覆盖作者已填写或恢复的名称。没有原生显示元数据时继续使用项目名或发布包检查得到的名称。该显示适配不改变包名、制品摘要、平台检查规则或已发布的展示名称。

「我的投稿」默认从原生管理器列出的当前 profile 本地已安装插件选择来源，包含已关闭插件；不自动扫描其他项目。「从指定目录查找」通过工作台目录选择器进入 home/workspace，仅查找所选目录自身及直接子目录，最多向下 1 层，不接受手填绝对路径。更深项目需进入下一层再选。切换入口、搜索和更换目录保留本次组件选择，同一真实项目按安装别名去重。原生本地安装链接可指向本工作台 `/data/home` 或 `/data/workspace` 下的已构建项目，包括嵌套、中文目录；Host 解析已安装声明后，从固定的工作台根目录逐级重新打开真实目标。其他目录、凭据目录和项目内的分发文件链接仍拒绝读取。Host 固定目录后先打开并验证根清单，再在 UUID 临时目录暂存有界快照。未声明 `engines.dsh` 的本地开发包，仅在暂存清单补入当前固定 DSH 精确版本，源项目不改写；已有声明保持并检查兼容性。随后以 `npm pack --ignore-scripts --offline` 生成实际发布文件，并用平台同一检查器验证原生入口、离线依赖和镜像兼容性。构建请在投稿前完成。Host 与平台归档检查复用 `@mothership/plugins/sensitive-path`，拒绝已知凭据路径（例如 `.git-credentials` 和 `.docker/config.json`）。发布文件、兼容范围和摘要以抽屉内的预览为准，上传重新生成相同快照。

提交时浏览器通过原工作台身份冻结包名、版本、摘要、大小、展示名、更新说明和目标资源。原生 `POST /api/mothershipPluginAuthor/invoke` 携带相同浏览器绑定摘要，网关在转发至确定实例前和返回数据前复核。Host 重新打包，只向固定运行时地址递交相符字节。源文件改变时回到文件预览。首次意图回包丢失时重试相同幂等键，确认旧意图未认领且已放弃后才替换。已认领的上传使用原意图和内存中的单用途凭据核对原对象，过期以平台返回的状态为准。同一工作台连接内切换原生页签会保留重提草稿，返回时按原投稿 ID 从本人列表恢复。待审记录由服务端返回的投稿 ID 定位，撤回时校验修订号。

在前述固定镜像、内部网络和只读 `/probe` 测试目录中运行 `node /probe/runtime-plugin-market.mjs` 可验证生产 overlay、原生客户端启动图与模块加载。`--managed-browser` 打开生产扩展与受控浏览器 API 的核查窗口。`--browser` 使用临时 bundle 检查安装确认接缝和热卸载，先用 `node packages/dsh-integration/__tests__/build-plugin-market-fixture.mjs <临时目录>` 生成夹具，把输出只读挂到容器的 `/fixture`。出现 READY 后执行 `node packages/dsh-integration/__tests__/open-plugin-market-browser.mjs <探针容器名>`，用返回的 agent-browser 会话核验。夹具模式在容器内创建 `/tmp/d1-probe-withdraw` 触发原生卸载。完成后在容器内创建 `/tmp/d1-probe-done`，结束客户端转发并清理专属网络和镜像。

仅在专属一次性探针容器中设置 `MOTHERSHIP_TEST_DISPOSABLE=1` 后，可运行 `node /probe/runtime-plugin-market.mjs --author-projects`，通过真实 Plugin Manager 本地安装和 Author Remote，检查 home／workspace 中文嵌套项目的选择、发布文件预览，以及未声明兼容范围时默认当前精确版本并保留源清单。该模式使用容器的 `/data/home`、`/data/workspace`，不能在成员工作台上运行。它还通过真实 Author Remote 组合 provider/consumer，核对实际上传摘要并交给原生 Plugin Manager 安装，调用 Host 消费者确认提供方生效，再检查双方 Client 启动图。加 `--managed-browser` 时，真实浏览器执行消费者并回报提供方标记；在结束探针前必须收到该标记。Docker 不可用时，这条原生探针不能被单测或视觉夹具替代。

投稿入口在「插件 → 我的投稿 → 新建投稿」。工作抽屉分为选择插件、准备版本、检查并提交三步。先从 `/api/v1/workbench/plugins/author-targets` 读取当前作者仍可维护的历史信息并回填自定义名称，也可新建信息；更新包名固定。普通更新使用新版本与新说明，驳回/撤回重提保留原说明。名称与说明沿用 120/2,000 Unicode 字符限制。页面切换与重检保留本连接的草稿，身份拒绝清理缓存。

Author Remote 提供 `projects/limits/preview/upload/reconcile`、`source/compose` 以及 `directories/find-projects/provenance`。目录和非安装项目使用 Host 会话内签发的标识，不能跨工作台复用；已失效来源保持原有缺失诊断。`source` 返回来源的可选原生条目及 `entries/whole/unsupported` 选择模式；`compose` 接收整包包名/版本与 `{projectId,entryIds}` 来源选择，不接受客户端任意路径。首次扫描前 32 个来源，其余逐项读取，每次组合最多 32 个来源。Host 每次从受限目录重新快照已构建发布文件，依赖/Client provider 在完整组合中复核；不会执行构建/安装脚本，也不单独发布内部组件。生成的一个 TGZ 继续使用原上传意图与原凭据核对协议。

投稿核对页独立显示源码与 Git 信息；Git 未安装、未关联、工作区有未提交改动、当前提交未推送或远端无法验证均不阻止投稿。Git 按需由开发者安装，镜像不预装，不自动 commit/push/fetch。只读观察本地仓库和当前分支所选远端（默认 origin），使用真实远端引用确认提交是否已在其历史中；远端领先且本地缺历史时显示未验证，不误判成未推送。仓库根目录存为 "."，页面明确显示“仓库根目录”；子目录显示相对路径，无法识别单独标明。已安装发布包只有 repository 声明时明确显示“仅有仓库声明”，不将其当完整源码。

源码信息随确认的上传意图冻结，复制到私有投稿记录，不进入公开插件定义、目录或 TGZ。作者可在投稿详情查看，平台管理员在审核的“源码来源”和已发布版本的同名页签读取当时快照；发布版本接口为 `GET /api/plugins/:id/versions/:versionId/source-code`。仓库地址删除用户名、密码、查询及片段，不保存成员绝对目录、原始 Git 错误或凭据。这些信息只是维护线索，不作为授权或源码与制品一致性证明；构建产物仍按原完整分发检查。

组合仅自动处理可稳定解析和重定位的原生声明；带配置覆盖的来源须整体加入。动态 YAML、匿名条目和同名根包不能安全自动改写时，使用「已有 Bundle」保留原结构。来源缺失保留为待处理项，作者补齐或明确移除；历史未记录来源时要求重新选源。冻结组合提示只用于回填，不授予路径或包访问权。

投稿检查保留拦截，并区分不受当前规范支持的加载方式、缺失文件、未声明或未随包交付的依赖、版本不匹配及不可用的宿主／Client 模块。检查器只返回已知规则、安全包内文件位置和模块引用，平台 HTTP 与原生 Host Remote 传递同一诊断；页面显示原因和修复建议，可「复制诊断与修复说明」交给 DSH 修改，构建后对同一项目「重新检查」。复制说明包含当前失败项目的标识、已知包名和版本；尚未读到包名时引导核对该项目的 package.json，避免误改其他插件。复制不可用时提供同一份可选中文本。各来源显示基本检查诊断，完整 Bundle 检查再定位跨来源问题。保留逐项复制、重新检查和手动复制回退，同时支持复制全部诊断。合成包可唯一定位的问题转换为原来源内的文件位置；共同冲突列出相关来源。重检重新读取实际文件，不自动提交或安装。

单个问题直接展示具体诊断卡片，包括规则、包内文件行列、原因和逐条修改建议，复制文本保留来源包名及查找项目的指令。patch 的相对文件入口仍不满足分发要求，整改说明指向原 patch 中的 `name` 字段，并引导使用 `package.json#exports` 的公开子路径。组合检查仅校验实际保留的组件，未选中的问题组件不阻断合法组件；错误位置始终使用原来源文件，不能让作者去修改生成的临时 patch。

## 创造模式协作投稿

在受管工作台的原生创造模式中，可说「帮我投稿这个插件」，或从右侧「开始 → 插件投稿」进入。页签复用「我的投稿」的选择插件、准备版本、检查并提交三步。选源明确时可自动准备到第三步。作者可返回修改，切换语言和收起侧栏保留输入。关闭有内容的草稿会询问是否放弃，刷新不恢复草稿。只有右侧确认对话框能启动本次投稿。原插件页入口继续独立使用。

- 运行时清单仅在当前成员拥有 `plugin.submit` 时返回 `pluginSubmission: true`。旧清单缺省关闭协作工具，原自检保留。新增的 `mothership_submission_open`、`get`、`update`、`check`（后三者同前缀）仅装配到 `cordis` 作用域。只检查时使用自检和只读目标查询，不打开向导。
- Host 每个活跃创造会话只保留一份内存草稿，校验页面、工作台绑定、草稿 ID 与修订。当前页只处理实时追加的工具调用。浏览器通过原生 Author RPC 的 `draft` 操作协作，读取当前发布目标及本人投稿后回传受限字段。页面不在线时工具会超时，不能绕过浏览器创建上传意图。收起侧栏不丢弃草稿，关闭会话或停止 Host 释放草稿，失联草稿在三分钟无续期后清理。
- Agent 打包会按工具作用域复查来源读取权限。重检失败使旧检查失效。展示名沿用已发布的自定义名称，版本冲突时等待作者决定。同版本同摘要无需重投。点击「让 Agent 修复」只发送诊断和请求方案，作者同意后才按原生文件权限修改及复检。
- 确认后沿用原单用途上传和回执核对。原生会话插槽显示简要回执卡，不触发模型。点击卡片在右栏查看当前状态、投稿时间和备注，可复制投稿编号。编辑新稿时查看旧回执，可返回原草稿继续编辑。当前浏览器只持久保存会话、轮次、工作台绑定摘要及投稿编号的关联，回看时重新核验详情。清除浏览器数据或更换设备仍可从「我的投稿」查看。

在固定探针镜像内执行 `node /probe/runtime-scoped-resources.mjs --submission-browser`。出现 READY 后用 `node packages/dsh-integration/__tests__/open-plugin-market-browser.mjs <探针容器名>` 打开隔离浏览器。在 `/data/workspace` 选择创造模式，发送 `SCOPED_PROBE_draft`，核对第三步及确认框。测试服务只接受一次确认上传并校验真实归档的大小和摘要。核对两侧回执后关闭转发，在容器内创建 `/tmp/d1-probe-done` 继续权限撤销探针。

## 创造模式自检

仅原生创造模式 `cordis` 注册 [开发 Skill](image/skills/mothership-plugin-development/SKILL.md) 和 `mothership_plugin_check`，保留原生 `dsh-doc`。预设替换时随原作用域一起释放。开发或修改 Bundle 后先完成用户授权的构建，再检查实际发布文件。普通安装、使用和阅读不会触发自检。准备投稿时另读[投稿说明](image/skills/mothership-plugin-development/references/submission.md)。

自检和投稿都用 `path` 指定源码目录，组合投稿在每项 `sources` 中传入 `path` 和 `entryIds`。相对路径（如 `.`、`demo`、`./demo`）以原生会话创建时选中的目录为准，也可传工作台工作区或用户目录内已授权的绝对路径。Host 拒绝越界、上级目录和符号链接，绑定目录引用供复检和上传使用。原生已安装包用 `projectId: "installed/包名"`，与 `path` 二选一。旧会话的 `projectId` 仍支持 `workspace`、`workspace/相对目录`。

可选 `target` 为 `submission` 或 `standalone`，仅补充分发提示。Host 通过工作台身份读取 `/api/v1/runtime/app-exports/limits`，复用投稿检查器，不需投稿或导出权限。自检结果区分通过、阻断和未验证，包含可安全公开的诊断。自检不写入源项目，也不执行安装、投稿或导出。功能验证和正式分发检查仍需单独完成。

## 从工作台导出应用

安装带有 `@mothership/dsh-app-export` 的托管运行包后，有 `plugin.export` 权限的成员可在「插件 → 导出应用」操作。旧运行包和无权限账号没有此页签。未配置对象存储时页面给出原因，开发和投稿入口不变。

1. 填写应用名称、SemVer 版本及可选描述。新建导出时默认不勾选任何业务插件，请手动选择一个或多个已安装的业务 Bundle。可按包名搜索，全选和取消全选仅影响搜索结果中可导出的插件。导出摘要随选择更新。Host 按原生加载顺序创建快照。不可导出的业务插件仍会显示，复选框禁用并说明原因。官方插件和平台内置插件不列入业务插件。无法重建的包可取消勾选，修复或重新构建后再检查。
2. 检查摘要、顺序、实际品牌、运行环境及依赖提示。纯外观插件自动包含。新环境会按包内默认值加载所选插件，包括你手动勾选的已关闭包。用户修改过的开关、模型、会话、文件、凭据和平台授权不会迁移。企业插件须确认有权分发，平台无法远程撤销、停用或更新下载副本。
3. 点击「生成应用包」。预览保留 10 分钟，刷新页面后直接重新检查即可替换未确认的预览。工作台在确认前准备领取任务，控制层接受后由工作台独立打包。关页不取消已确认任务。
4. 生成后自动打开「最近导出」，关闭后可从导出页右上角再次打开。失败或取消后点击「重试」，系统会恢复名称、版本、描述和仍可用的原插件，包括手动勾选过的关闭项。已移除或不可用的插件会列出提示。检查当前版本及依赖，重新确认企业插件分发权后再生成。若任务长时间没有进展，可先取消再重试。首屏显示最近 20 条，点击「加载更多」查看更早记录。中英文切换不重放操作。
5. 下载 `.tar.gz` 并核对 SHA-256。24 小时内可从 DSH 的「插件 → 导出应用 → 最近导出」重新下载，下载时会复核权限。部署前审阅业务代码，检查是否写入了地址和秘密。按[独立部署模板](#独立部署模板)在目标环境配置模型和外部服务。

Host 在本地使用启动器绑定的工作目录和 DSH Home，在云端使用工作台授权目录。原生 RPC `mothershipAppExport/invoke` 只交接选择、预览、任务引用和状态。按当前安装来源和安装标识区分企业与个人插件。独立安装的本地版本可与同名企业历史记录并存。企业安装变更中、安装标识仍指向企业版本或来源指向受管归档时，不允许按个人插件导出。受管插件优先读取与授权版本摘要相符的缓存，损坏时只下载同一版本。个人本地归档须在允许目录中并匹配 pnpm 锁文件，否则从已安装内容尝试离线重建，不拉取其他版本。已安装的 pnpm 硬链接须与已知内容存储的摘要和文件身份一致。无法证明安全的链接、项目外依赖或不符合当前 DSH 的发布内容会阻断导出。

个人项目暂存后用 `npm pack --ignore-scripts --offline` 确定实际发布文件。预览以各包的归档 SHA-256 标识输入，因而命中缓存时仍有快照与单包检查成本，跳过应用归档生成与上传。未命中时 Host 只读取冻结制品，生成后按任务许可上传。平台复核完成后才允许下载。工作台内容不会通过浏览器上传。

上文的 `runtime-scoped-resources.mjs` 探针在一次性容器中通过模拟模型验证创造模式的工具注册、实际自检及其他预设隔离。它还调用原生插件管理器和导出 RPC，使用回环测试服务核对分段和压缩包摘要。该探针不覆盖平台鉴权、真实模型和对象存储。运行下列测试可检查 Host 的来源与重试，以及生产界面在模拟网关下的桌面、手机和双语交互。预览服务器和浏览器测试分别在两个终端运行，后者需要 `agent-browser`。

```sh
bun test packages/dsh-integration/__tests__/app-export-host.test.mjs packages/dsh-integration/__tests__/plugin-packager.test.mjs
bun packages/dsh-integration/__tests__/plugin-market-ui.preview.ts
node packages/dsh-integration/__tests__/app-export.browser.mjs
```

## 外观插件

外观插件 `@mothership/dsh-appearance` 从 `@mothership/ui` 的公开主题和品牌数据构建，经 DSH 原生客户端模块加载。主题服务覆盖配色和基础几何，具名插槽替换侧栏及首页标识，`data-slot` 限定侧栏文字与交互色；不修改 DSH 包文件，不另建会话界面，不移动原生折叠按钮。浅色使用暖白主区、白色面板；深色复用控制台的炭灰主区、灰色面板和输入区，侧栏均保持深绿。浏览器沿用 DSH 保存的浅色、深色或系统偏好，原生代码和终端维持对应模式的专用配色。卸载插件撤回颜色覆盖、局部样式、品牌和 favicon。首屏通过官方 `webserver/index-inject` 扩展事件衔接主题及加载屏，控制层网关不改写 HTML。

外观插件不调用平台接口。托管模式下，`@mothership/dsh-workbench` 读取在线品牌和账号，向外观插件提供可选的标题后缀，负责控制台入口、设备、重连、更新、重启和语言同步。停用外观时一并停用管理插件。二者的加载和回退以整代运行包为单位。独立部署只安装外观插件，启动时通过局部补丁提供包内品牌，非法品牌参数由 Host 回退到默认值。

控制层为新建工作台传入公开的 `MOTHERSHIP_CONSOLE_URL`，用于账号菜单的「打开控制台」新标签页链接；不传内部 API 地址或凭据。构建必须使用仓库根上下文，以免共享主题和镜像外观产生分叉。

侧栏底部、设置上方显示当前工作台账号的姓名，下方一行显示云端或本地电脑的类型图标、类型和设备名。本地设备名使用登记名称，云端使用「云端工作台」。悬停可查看完整姓名、邮箱、所属组织和设备名；收起侧栏时保留用户图标。该入口沿用返回控制台链接，未配置公开控制台地址时只展示身份。浏览器标题在原生标题末尾追加 `(用户名@设备名)`，继续保留 DSH 的会话标题更新。两处共用 `/api/v1/workbench/resources/account` 的只读身份投影，独立于资源目录和用量服务；页面加载、重新可见及窗口获得焦点时刷新，读取失败清除旧姓名。身份取工作台交接时绑定的账号，控制台切换账号不改变已打开工作台的归属。资料只保留在浏览器内存中；卸载工作台管理插件清除账号后缀，卸载外观插件恢复原生标题。

受管启动 patch 统一停用 `ui-settings-account` 和依赖它的 `ui-account-notifications`，隐藏 DeepSeek 官方个人账号的登录、意见反馈、余额与通知界面。侧栏自动回退到原生「设置」按钮，保留原生设置及企业账号信息。这项工作台默认策略不受外观开关和企业资源配置影响；已有实例在成员确认更新运行包后生效。官方账号服务与个人 API Key 配置不由这项界面策略移除。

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

知识库清单行带 `kind: knowledge`，通过独立的 `/api/v1/runtime/knowledge/:versionId` 只读 MCP 调用。定制 Agent 的 `knowledge` 固定绑定版本，和普通 MCP 分开校验；未选中的库不会进入它的系统资源作用域。上游 API Key、原生库 ID 和管理凭据不写入清单。

## 独立部署模板

云端与本地运行包在构建期生成 `app-export/standalone.json`。其中包含纯外观 npm 归档、[中文部署说明](image/standalone/README.md)、[英文部署说明](image/standalone/README.en.md)、启动和安装脚本、容器配置及独立 npm 锁文件。生产控制层使用云端构建阶段留存的可信副本。源码开发时第一次使用导出能力会用 esbuild 构建相同副本，修改模板后须重启开发进程。构建前核对 Node.js 24.24.0、pnpm 11.28.5 和 DSH 0.2.2-rc.5。升级时同步更新独立锁文件、Dockerfile、部署脚本与模板版本，并重新验证两种安装路径。

`@mothership/dsh-integration/standalone` 向控制层提供品牌投影、版本摘要和归档验证。工作台先用相同逻辑固化品牌，只保留名称、标题、Logo、favicon 及调色选项。未配置品牌时正常使用 Mothership，配置无效时才提示回退。随后按确认顺序从冻结文件流式生成 `.tar.gz`。控制层逐个核对 USTAR 头、路径、文件类型、字节数、摘要、模板原文和品牌，逐个把业务包交给检查器。格式 1 只接受规范的普通文件、零填充和完整结束块。单次最多 50 个业务包，外层压缩前后分别限制为 600 MiB、500 MiB。

从独立模板 1.0.1 起，独立应用和对应的云端运行包在启动 DSH Web 时给 Node.js 传入 `--report-exclude-network`。Linux 首次写入会话时，文件锁模块通过诊断报告识别 glibc。跳过报告中的网络信息可避免反向 DNS 查询阻塞插件列表等请求。此参数不写入 `NODE_OPTIONS`，也不改变应用的联网配置。旧交付包保留原启动行为，需更新工作台运行包后重新导出。

从 `buildVersion: "3"` 起，下载文件去掉 `.tar.gz` 后与解压目录、默认 Compose 项目同名。例如，合同助手 1.0.0 的目录为 `app-1-0-0-<16 位摘要>`。短摘要取自原始名称、版本、描述、构建信息、品牌及按安装顺序排列的插件名称、版本和内容摘要，使用 SHA-256 前 16 位十六进制字符。即使目录前缀相同，内容不同也能分别部署。短摘要仅用于命名。保留期内的旧包仍按原文件名下载。

多应用并行部署须设置不同的 `DSH_PORT`。重命名目录或部署同一包的多个副本时，分别指定不同的 `COMPOSE_PROJECT_NAME` 或 `docker compose -p` 项目名，避免复用命名卷。

首次安装需要网络。交付目录里的 `./install.sh` 在 `runtime/` 安装固定运行时，通过 DSH 原生 CLI 按顺序从本地插件归档安装，关闭脚本，核对版本和加载顺序后启用新 Profile。Docker Compose 将应用数据放入挂载在 `/app/data` 的命名卷。使用同一制品重启保留数据，换制品须使用新目录及新卷。Web 认证使用 DSH 原生令牌和 Cookie，启动链接仅写入权限为 0600 的 `data/launch.url`。请独立核验模型、业务服务、Skill 和工具。部署前还应核对整包 SHA-256、审阅插件代码及其分发许可。

### 合同助手 Linux 探针

以下命令从仓库根目录执行，使用临时目录、独立 Compose 项目和空数据卷。首次构建需要网络。第一个容器复用已装好依赖的镜像，断开外网后运行 Linux 原生安装和启动脚本。第二个容器使用 Compose 配置，在容器具体 IP 上启动。两次都使用相同的插件、模板和原生 DSH。

```sh
probe="$PWD/packages/dsh-integration/__tests__/runtime-contract-assistant.mjs"
scratch="$(mktemp -d)"
bun packages/dsh-integration/__tests__/contract-assistant.mjs "$scratch/contract.tar.gz"
tar -xzf "$scratch/contract.tar.gz" -C "$scratch"
(
  cd "$scratch"/contract-1-0-0-* || exit 1
  export COMPOSE_PROJECT_NAME="contract-probe-$$"
  docker compose build
  docker run --rm --network none --entrypoint node -v "$probe:/probe.mjs:ro" "$COMPOSE_PROJECT_NAME-app" /probe.mjs
  docker compose run --rm --entrypoint node -v "$probe:/probe.mjs:ro" app /probe.mjs --container
  docker compose down --volumes
)
```

夹具通过工作台 Host 选择两个本地项目，冻结发布文件，用模拟上传接收器保存结果并逐包回读检查。第二个包覆盖合同条款，加载顺序与包名排序相反。Linux 探针使用一次性模拟模型和回环 MCP 服务，核验原生登录、Agent 预设、人设、Skill 正文及附件、MCP 注册、调用和结果。测试不访问控制层，不使用真实模型凭据。Compose 探针追加 `--service-ports` 并在 `--container` 后追加 `--hold` 可保留两分钟，供手动检查客户端。探针只用于空白测试环境。

## 工作台语言

云端与本地运行包均由 `image/build/managed-directory.mjs` 构建。工作台管理、资源、企业插件和应用导出客户端分别向原生 `locale` 服务注册中英文文案，复用原生语言选择器。侧栏和插件页签使用动态标签，内容组件订阅语言变化。显示名称、个人目录、组织以及模型和插件等业务数据保留原文。金额仍为人民币，用量按上海时区显示。

启用外观插件并提供控制台地址后，控制台打开的工作台使用浏览器消息同步中英文。控制台使用 `zh-CN`、`en-US`，工作台使用 `zh`、`en`。控制台偏好保存在本机浏览器，工作台原生设置仍由 DSH 保存。仅打开工作台时，保留已保存的其他原生语言。控制台从打开新窗口时开始记录语言选择，覆盖工作台启动、等待连接地址和插件加载阶段。取得并核验交接地址后才开始握手。打开或刷新期间的最后一次主动选择，在收到并验证该窗口的就绪消息后只补发一次。若双方在首次握手前都操作过，以工作台的主动选择为准。就绪消息只标记是否有本地操作，不传递其他原生语言的标识。用户在工作台选择其他语言后，即使 DSH 尚未确认保存，切回标签页也不会覆盖这次选择。用户在任一端明确选择中英文可恢复同步。工作台加载设置期间，保留控制台最后一次明确选择，后续焦点握手不会覆盖它。切换语言无需重启。禁用外观插件时，资源和企业插件仍跟随 DSH 自己的语言设置。关闭原控制台标签页或两端同时刷新丢失窗口引用时，从控制台重新打开工作台即可重新连接。

### 失败提示与兼容性

新增可见失败时，先区分平台 JSON、原生 RPC、运行包诊断与本地状态，再检查现有原因和对应的恢复动作。四个托管客户端由 [Locale 适配](image/locale.mjs) 分别注册 [中文](image/locales/zh.json) 和 [英文](image/locales/en.json)。保存状态、已审核的码和必要的标识，在渲染时调用 `msg`。切换语言只更新显示，不重放请求。审核意见、包名、用户输入和第三方自有文案保留原义。

| 入口 | 信号、展示与恢复 | 主要验证 |
| --- | --- | --- |
| 交接后的账号、重连 | 浏览器工作台入口负责交接页。工作台管理插件清除失效账号，按连接状态提示。探测 401 后等用户显式重连，临时断线保留退避与截止时间。窗口、来源和握手仍由原有语言同步核验 | `appearance-account`、`language-sync`、`native-recovery-adapter`、`workbench-recovery` |
| 更新与重启 | [运行包原因](image/workbench/failures.mjs) 区分检查、重启、更新被拒和已受理的结果。先判断当前可用性，再展示候选包失败或回退原因。本地旧启动器返回空状态时仍可重启。运行包更新回执丢失只按原操作编号查询。设备换连时返回 503，仍须通过原会话和绑定校验。重启发出后无法确认结果时返回 503 和 `RESULT_UNKNOWN`，提示重新连接核对状态，不重放重启 | `cloud-release-update`、`cloud-dsh-menu.browser` |
| Relay、Bootstrap、安装器 | 就绪探针、HTTP 和 WebSocket 仍按原协议传输。同步状态限于 `current/pending/disabled/unknown`。安装器 IPC 只公开已知运行包原因，文件系统异常按校验失败处理。日志和机器字段不翻译 | `business-errors`、`cloud-release-install`、`runtime-websocket-relay` |
| 目录、文件、详情、偏好、扩展运行和用量 | [资源面板](image/resources/view.mjs) 按操作展示超时、限流、无效响应或安全摘要。401/403 清理视图，详情 404 移除失效版本，偏好 409 刷新目录。额度和用量按各自结果判定可用性。`errors.quota/report` 保留公开文本，`errorCodes.quota/report` 只接受对应的 `MODEL_PERSONAL_QUOTA_UNAVAILABLE` 和 `MODEL_PERSONAL_REPORT_UNAVAILABLE`。旧响应缺码时按分区显示，恢复成功不保留旧码。重新请求、身份切换和租期到期清除失效的详情 | `resource-viewer-state`、`resource-viewer-view`、`viewer` |
| 企业插件、投稿、撤回、安装、恢复 | [插件原因表](image/plugins/failures.mjs) 分开维护投稿、检查和安装分类。网关码在客户端转为原生短码。Host 只传公开位置、规则和过滤后的诊断，英文整改步骤在 [诊断词典](image/locales/diagnostics-en.json)。保留投稿意图、安装操作编号和账本阶段。原生 RPC 只抛普通异常时，以当前绑定只读复核已安装清单，禁止从英文句子推断权限或重放写入 | `plugin-author-diagnostics`、`plugin-packager`、`plugin-market-state`、`plugin-installer` |
| 企业模型 | 原生适配器将托管网关四种已知拒绝映射为 `HTTP_403` 和固定安全描述。原生聊天节点只保留这两项。[资源插件](image/resources/model-failure.mjs) 仅对该码下的已审核原文做显示翻译，复用原生失败与重试组件。无兼容插槽时沿用安全原文。不得据此判权、重试或改写会话历史、工具结果和模型输入 | `business-errors`、`runtime-gateway-errors` |

[浏览器失败投影](image/api.mjs) 校验内容类型、响应结构、错误码和请求编号一致性。只对明确支持的原因给出专用提示，500、未知码或旧响应按状态和操作回退。详情只展示可确认的码和当前请求的 UUID。操作编号与 HTTP 请求编号分开，禁止把查询编号当成历史失败编号。不要将响应正文、异常对象、上游诊断、路径、凭据或任意参数直接传给翻译函数。新增参数必须逐字段校验，并补两种语言的占位符和缺参用例。

从仓库根目录运行以下检查。`cloud-release-build.test.mjs` 使用离线适配器夹具，分别加载云端归档和本地目录中的五个 ModuleLoader 入口，检查词典注册和卸载。真实宿主验收还需要使用锁定的原生 DSH 依赖构建运行包，在隔离工作台复核桌面、手机、浮层开关、切换语言和请求次数。运行包构建方式及镜像探针见本包的外观、插件和模型章节。

```sh
bun test packages/dsh-integration
bun run check:api
bun run check:i18n
bun run check:ui
bun packages/dsh-integration/__tests__/cloud-dsh-menu.browser.mjs
```

## 资源与用量插件

`@mothership/dsh-resources` 使用原生 `sidebar.panellist` 和 `main` 扩展增加「资源与用量」，保留原生侧栏、折叠按钮、会话和模型选择。默认显示当前组织的授权模型和本人跨组织共享的额度、本周期实际消费、输入/输出 Tokens、请求数及待结算数量；Skills、MCP、知识库、Agents 分别支持搜索和资源详情。Skill 预览原始文本文件，MCP 查看已发布工具定义，知识库显示绑定版本及只读检索能力，Agent 查看指令及 Skill/MCP/知识库的精确版本依赖。详情版本切换只改变预览，不升级或安装资源。

直接授权的 Skill、MCP、知识库及支持开关的扩展资源提供「普通对话启用」开关与开启/关闭筛选。开关仅影响当前工作台的普通对话。控制层 PostgreSQL 按组织、成员、工作台来源、稳定工作台 ID 和资源 ID 保存偏好。新工作台和首次授权默认开启。重启、重建、重绑和资源升级保留选择，撤权后无法使用，重新授权后恢复选择。永久删除工作台时清理偏好。关闭不移除授权目录，也不改变 Agent 固定依赖；详情和关闭行可查看仍使用该资源的 Agent。仅供 Agent 使用的历史依赖只读展示，模型和 Agent 保留原生选择。偏好保存后通过现有清单轮询同步，已进入会话上下文的内容不会被清除。

浏览器通过 `PATCH /api/v1/workbench/resources/items/:id/preference` 提交 `enabled`、`revision`，携带目录的 `X-Mothership-Resource-Binding`。网关核验同源与绑定，事务内复核原登录、成员及工作台实例；修订冲突刷新后重试。浏览器不持久缓存授权目录、正文或统计，也不把开关保存在本地作为事实来源。

可选知识库及 Agent 目录读取分别受 5 秒期限约束，失败时仅显示对应分类暂时不可用，其他目录和个人用量仍可查看。保存期间目录暂时失联会重新复核并恢复开关；较新的修订或直接授权失效不会被迟到的保存响应覆盖。

列表展示用途、发布版本、MCP 已发布工具数量及 Agent 的 Skill/MCP/知识库依赖数量；这些信息来自所展示的已授权版本。详情保留资源标识、来源、版本和使用范围，模型没有用途字段时展示已声明能力。

展示查询走工作台浏览器 origin 下的 `/api/v1/workbench/resources/catalog`、`/usage`、`/items/:id` 与 `/items/:id/file`。这些只读接口由控制层工作台网关直接处理，使用签发时的 HttpOnly 浏览器工作台会话核验账号、组织、成员和实例，返回前再次检查身份和实例。请求中不能指定其他账号或组织，沙盒运行凭据不获得查询本人跨组织用量的权限。服务端不把原始 manifest、模型供应商地址或密钥、MCP 连接配置传给浏览器。

目录只列当前授权发布和有效 Agent 的固定依赖版本；旧模型配置修订在新修订生效后不能继续当作原版本查看。客户端每 15 秒复核目录及版本授权，最长展示租期为 30 秒；断连立即清掉资源正文，租期到期隐藏旧清单与金额。访问被拒绝则清除全部展示数据。用量单次请求最多等待 120 秒，展示仍依赖目录租期，断连、身份变化和失权会取消读取。额度和用量分别报告失败，读取消费日志失败不隐藏仍可取得的额度。两者跨上海自然月时重新对齐周期，实际消费只来自用量报表，不用额度计数代替。

企业资源配置存在时自动装载此插件，不受 `MOTHERSHIP_DSH_APPEARANCE=false` 影响。插件复用原生 React 和外观主题；关闭外观时退回原生主题变量。它不展示无运行时证据的逐资源同步或会话加载标记。

标签页隐藏时清空资源正文，暂存正在查看的资源、版本、文件路径和滚动位置。回到同一工作台后，先复核目录中整条详情路径的授权，再重新读取详情及文件。成员在等待时关闭抽屉会取消恢复。

真实镜像启动与客户端模块探针：

```sh
docker run --rm --entrypoint node \
  -v "$PWD/packages/dsh-integration/__tests__/runtime-resource-viewer.mjs:/probe.mjs:ro" \
  mothership-dsh:0.1.0 /probe.mjs
docker run --rm --entrypoint node \
  -v "$PWD/packages/dsh-integration/__tests__/runtime-resource-viewer.mjs:/probe.mjs:ro" \
  mothership-dsh:0.1.0 /probe.mjs --disabled-appearance
```

本地交互验证：

```sh
docker build --target probes -t mothership-dsh:resources-dev -f packages/dsh-integration/image/Dockerfile .
bun app/server/workbench/__tests__/resource-viewer.preview.ts
```

它启动独立的 `mothership-dsh:resources-dev` 容器和真实工作台网关，使用虚构资源与统计，不连接用户实例或生产数据。默认入口 `http://127.0.0.1:4179/open`，首次启动等待 DSH 就绪后重新打开。`DSH_RESOURCE_PREVIEW_IMAGE` 可指定测试镜像，`DSH_RESOURCE_PREVIEW_PORT` 可指定入口端口；退出进程会删除它创建的 `mothership-dsh-resources-preview` 容器。验证材料位于 `__tests__/`，不属于生产入口。

企业模型清单为当前工作台自动下发代理凭据，服务端映射到真实的 LiteLLM 受限虚拟 Key，仅能访问本账号、本组织和当前工作台已授权的模型；共享同一平台账号的费用预算。原生 LiteLLM Key 只保存在服务端，沙盒凭据不能直连 LiteLLM 绕过权限及计费归属校验。模型调用仍经控制层核验当前成员和工作台状态，再转给 LiteLLM。暂停、撤权或轮换后旧 Key 失效，个人第三方模型配置保持原生行为。供应商密钥和网关主密钥不进入沙盒。

模型复用 DSH 的 pi-ai 适配器，构建时从固定发行版随包的源码打包模型配置解析器；升级 DSH 时运行上述真实镜像测试。Skill 原始文件按版本下载和校验摘要，安装到独立于个人设置的目录；同名不同版本各有目录。定制 Agent 的作用域只挂载发布时固定的系统 Skill/MCP，普通和个人预设加载当前直接授权目录，个人资源维持原生设置。预设声明只传版本 ID，运行插件从进程环境读取平台连接凭据，不把 bearer 序列化到浏览器。MCP 冷启动允许 75 秒，覆盖平台工具沙盒启动与握手预算。工作台以原生设置保存首个可用网关默认模型，并替换失效的企业默认模型；个人模型、仍可用的默认模型，以及既有会话记录的模型选择都保留。

会话已绑定的 Agent 指令不会随发布改写。仍获授权的历史版本保留在选择器中；撤权后无法再用对应预设新建或恢复会话。服务端继续直接校验模型、MCP 调用权限。已经进入会话或被复制的文本无法远程收回。

[部署、环境配置与运行约束](../../docs/operations/deployment.md)

托管模型适配保留原生 QUOTA、AUTH 和 RATE_LIMIT 分类，平台权限拒绝按上文的工作台语言规则展示。普通 stream 与 prepared call 使用同一包装。真实适配回归：

```sh
docker run --rm --network none --entrypoint node \
  -v "$PWD/packages/dsh-integration/__tests__:/opt/mothership/probe:ro" \
  mothership-dsh:0.1.0 /opt/mothership/probe/runtime-gateway-errors.mjs
```

### 企业插件安装与恢复

工作台 Host 使用签名实例凭据读取 `GET /api/v1/runtime/plugins/context`，以该身份下的精确发布版本下载归档。原生 Plugin Manager 以生成的本地 tgz 路径和预期包名、版本进行离线安装。Host 在启用前重新核验当前授权、摘要和操作代次。更新保留原生 profile 配置层和成员数据。候选版本失败后，只有旧版仍获授权且缓存归档完整才尝试恢复。安装或恢复旧版遇到原生待重启回执时，工作台显示插件当前是否运行。成员手动重启后，可在企业插件目录或受管详情点「核对重启结果」，沿用原操作 ID 继续。候选版本下架属于本次操作结果，安装回执中的平台策略对应实际安装的精确版本。

安装或更新中断后，在「企业插件」对应卡片点击「继续安装」或「继续更新」。工作台沿用原操作编号和目标版本，核对本地状态与当前授权后继续。已从目录移除的插件仍可在列表下方核对上次操作。

`$DSH_HOME/mothership/plugins/` 保存每项资源的安装账本和恢复归档。本地启动器为每个实例单独设置 `DSH_HOME`，云端默认为 `/data/home`。移动或恢复工作台时，应与同一工作台的原生 profile 一起保留。管理操作核对原生本地包来源及安装实例，原生卸载成功会使该来源失效。工作台回执带有代次，确认框重试会使用同一操作核对未知结果。原生管理器按包名执行启停和卸载，公开接口没有按来源条件执行的原子操作。Host 在检测到并发原生操作时中止后续步骤。

Host 启动时、外部原生管理操作结束后，以及默认每 5 秒，复核本工作台已安装的精确版本。只有完整匹配当前请求的策略，或签名实例收到的、带当前工作台和实例绑定的明确身份拒绝，才更新停用决定。网络故障沿用持久策略。确认撤权后关闭受管安装，保留归档、配置、成员数据和此前的成员选择。授权恢复后，成员可在原生已安装详情点击「开启企业插件」发起新的开启操作。核对撤权前的操作只读取结果，原生生效配置漂移也会保留关闭要求。

原生 Host 在受管状态中返回开启代次 `enableEpoch`。每次明确撤权会更新该值。开启按钮把看到的代次随 `toggle(true)` 提交，Host 在首次写入操作检查点时保存它。授权读取暂时失败时，按钮重试沿用同一操作 ID；Host 重启后也能从检查点核对。新一轮撤权会使更早的开启请求失效。旧格式账本已处于强制关闭时，成员须刷新受管详情后重新点击开启。

工作台先将本轮策略决定应用到本地并持久保存，再通过独立的有界队列回报原生运行观察。热应用被覆盖时 Host 重试停用；原生管理器要求重启且插件仍在运行时，详情会提示成员显式重启。重启后 Host 重新核对实际组件和生效开关。此机制管理企业插件在该工作台中的受管安装；成员自行复制的代码仍属于其本地执行环境。

从仓库根目录设置专用的 `MOTHERSHIP_TEST_DATABASE_URL` 后运行 `bun app/server/workbench/__tests__/plugin-center.preview.ts`，可从控制台进入两个独立组织的空工作台。夹具另提供平台管理员自己的成员工作台，以及同一普通作者在另一个组织的工作台。作者在「我的投稿」选择 `weekly-report` 发布首版，`weekly-update` 提供激活失败的升级候选，`weekly-fixed` 提供后续可运行版本。三个目录均为预览专用的已构建项目。预览每次构建新标签；升级固定 DSH 时还需重跑原生 Plugin Manager 探针、重导出镜像兼容目录，并核对由 Host 动态注册的 Client 与其提供方。当前 web profile 的浏览目录 Client 依赖 auto picker Host。

只调整扩展界面时，可运行 `bun packages/dsh-integration/__tests__/plugin-market-ui.preview.ts`，在 `http://127.0.0.1:4195` 对照真实展示组件。`?theme=dark` 切换深色，`?empty=1` 展示空项目，`?records=1` 展示投稿记录。该夹具使用共享主题和隔离数据，不连接平台、不执行投稿或安装；原生插槽与实际运行仍由上述 DSH 镜像探针验证。

## 受管主题

工作台从 `GET /api/v1/workbench/appearance` 读取外观。网关使用交接时绑定的账号，在返回前复核授权。受管插件通过 `?visualTheme=1` 请求主题，本地直连启动器可透传查询参数。这个参数只声明客户端能力，不参与身份、权限或主题选择。

| 请求 | 成功响应的 `data` |
| --- | --- |
| 仅出现一次 `visualTheme=1` | `{ brand, visualTheme, themeKey?, digest?, unchanged? }`。有效主题须启用 `targets.workbench`。无可用主题时返回 `visualTheme: null`，省略扩展键 |
| 缺少 `visualTheme`、值未知或参数重复 | 沿用旧端的 `Brand | null`，跳过账号主题读取。未配置控制台地址的工作台也使用此路径 |

控制层与云端、本地运行包可分别升级。旧网关忽略查询参数时，新客户端仍可读取裸品牌，收到 `null` 则恢复内置品牌，两种情况都会清除先前的主题和扩展键。部署品牌仍可包含 `loginHeading` 和 `loginCopy`。DSH 和各插件通过[原生 Locale 服务](#工作台语言)维护自己的译文，切换主题不改动词典或语言偏好。原来依赖主题改写的文案须迁回对应插件的语言资源。

工作台外观读取上限 500 ms，品牌与主题共用本次安装快照。带场景图时返回生效制品的 `digest`。受管端只在本次交接的内存快照仍有有效场景图时携带该摘要。网关每次重新解析身份、权限、策略和运行代次，摘要匹配时返回 `unchanged: true` 和 `visualTheme: null`，仍传递最新品牌与主题键。客户端仅在命中且主题键、摘要同时相符时复用快照。其他 `visualTheme: null` 响应立即清除主题、摘要和扩展键，即使新品牌图片解码超时也不会恢复旧主题。管理插件通过已有展示事件传递结果，启动、重新聚焦、页面恢复可见或收到 `mothership:appearance-change` 时刷新。普通网络故障不触发撤权。首次读取期间的焦点和可见性事件合并补读一次，明确的外观变化还会阻止旧响应重新生效。

云端工作台重启时，若原账号仍有权限且目标暂不可用，连接检查、账号和外观读取返回 503 `NOT_READY`。客户端保留最近一次有效外观，清空暂时读不到的账号信息。账号或外观读取返回 401 或 403 时，立即清除品牌、主题和扩展键，丢弃旧响应。旧网关在重启期间也会对这两项读取返回 401。收到这类 401 或临时 503 后，仅在后续连接检查通过并核对原账号、组织、工作台和访问方式后，才按需补读失败项。连接恢复时，在途的旧请求作废并重新读取。连接检查拒绝访问或原身份不符时同时清空账号资料，须重新交接。外观或账号读取返回 403 后，外观须等新交接才可恢复。未配置控制台地址时只有裸品牌，临时 401 后可在下次聚焦时重新向网关请求品牌。

`visualTheme` 只含协议版本 `themeApiVersion: 1`、明暗色板 `light` / `dark`、字体预设 `font` 和可选场景图 `scene`。从主题素材中仅提取 `assets.scene`，不传其他插画和遮罩。协议、字体或色板不兼容时保留部署品牌。场景图须通过主题包的大小、格式与像素校验，网关和客户端再次检查 PNG 或 WebP 数据及 1 MiB 上限。图片无效时仍应用色板和字体。

外观插件使用原生 Token 与 `conversation.hero.frame`，保留上游子节点、会话与折叠交互。原生新会话在对话列上方显示场景图，矮屏按可用高度缩减。进入会话、撤回主题或缺图时移除装饰，输入区保留原位。独立导出应用只保留品牌快照。

独立的工作台插件可监听 `window` 的 `mothership:presentation`，订阅后派发 `mothership:presentation-request` 读取当前状态。`detail.themeKey` 只随有效的 `visualTheme` 返回，来自该账号当前选择或实际生效的默认扩展。使用内置深绿、未启用工作台主题或撤销时均无扩展键。旧运行包不转发该字段。切换、停用或收到无详情事件时清理相关样式、定时器与请求，保持原生会话和草稿。该事件仅用于展示，不改变操作入口或资源权限。
