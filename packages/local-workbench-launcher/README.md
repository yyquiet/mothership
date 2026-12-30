# 本地工作台启动器

此包独立发布，使用 [package-lock.json](package-lock.json) 和 [Node 发行清单](src/install/node-assets.mjs)。运行环境要求 Node ≥ 24.24.0，引导脚本按清单精确匹配 Node 版本。固定启动器与可更新的运行包分别维护。发行流程见[本地原生工作台接入](../../docs/operations/deployment.md#本地原生工作台接入)。

Linux 本地工作台只在启动 DSH Web 子进程时传入 `--report-exclude-network`，避免首次写入会话时生成 Node.js 诊断报告的反向 DNS 查询阻塞请求。报告仍提供 glibc 版本。启动器不改写 `NODE_OPTIONS`，macOS 和 Windows 的启动参数保持不变。

本地运行包与云端共用 [DSH 构建入口](../dsh-integration/image/build/managed-directory.mjs)。构建受管目录和签发运行包时，使用同一次控制层镜像导出的完整能力清单和构建记录。检查器按云端环境自检，设备仍按自身平台安装 DSH 依赖。外观和工作台管理拆分后，控制台地址只传给工作台管理插件。导出 Host 随运行包携带独立部署模板。启动时核对本代声明的 Host 和客户端，旧运行包仍由自身的启动代码装配。出现问题回退整个运行包，不单独替换外观或管理插件。

控制通道使用 `directApi: 2` 协商「在本机打开」。旧版控制层或固定启动器只提供普通中转。直连只接受配对时记录的控制台源提交的交接表单。票据暂存在进程内，交接页用一次性标识和同一浏览器的临时 HttpOnly Cookie 发起同源兑换，再确认本机会话。复制地址不能转交登录。运行包与监督进程之间的 IPC 版本保持不变。

## 工作台管理脚本

1.2.0 起，构建器为 Windows 和 macOS/Linux 分别生成 `v1/manage.cmd` 和 `v1/manage.sh`。入口与原引导共用 Node 检测、安装和权限处理，包含 [菜单加载器](src/install/menu-loader.mjs) 和 [启动器安装器](src/install/bootstrap-install.mjs)。浏览器按工作台填入一份 Base64URL 编码的数据。首次配对文件含短期凭证，编码不提供保密性。补下载的管理文件包含平台、工作台 ID、名称和操作系统，不携带配对码。

用户点击下载时，控制台将当前语言写入入口，取值仅限 `zh-CN` 和 `en-US`。入口在准备 Node 之前为当前脚本进程设置语言。以后菜单更新和离线打开仍沿用下载时的选择。旧文件和手动执行的命令继续按终端环境选择语言。首次配对默认建议在当前用户的 `Mothership` 下新建以工作台命名的独立目录，确认后才创建。已保存的项目路径与待恢复的配对记录不受影响。

[管理菜单](src/install/management-menu.mjs) 作为独立的 `v1/manage.mjs` 发布，只依赖 Node 内置模块。模块加载时不得执行用户操作。更新检查共用 5 秒时限，依次请求 `release.json` 和有变化的菜单。入口只用配置的同源路径，核对协议、目标系统、长度和 SHA-256，信任部署平台和下载链路。缓存按源地址摘要放在 `cache/<摘要>/v1/`，保留当前和上次可用版本。更新失败可以使用已有缓存，开始操作后不会自动回放。

菜单使用标准输入向本机 CLI 的 `manage` 动作发送一次请求。实例操作通过 [management.mjs](src/instance/management.mjs) 互斥。监督进程确认连接且 DSH 就绪后才更新实例的 `launcher.json`。离线启动沿用本机身份和监督进程重连逻辑。启动器更新先完成准备，用户确认后才停旧实例。保留命令行入口与既有运行包验签规则。

## 启动与恢复

固定启动器通过本机 IPC 的 `nativeReadyMs` 给原生 DSH 每次 60 秒，涵盖等待监听地址和本机鉴权。仅当就绪检查超时，运行包才会等旧进程退出，重新准备扩展并再启动一次。期间设备保持「启动中」。进程异常退出、扩展校验失败、用户停止和撤权均不触发这次重试。单个运行包的总时限为 150 秒，包含清理和扩展检查。配对和恢复命令仍先等 50 秒，仅在监督进程已取得凭证并持续报告启动中时延长，最多覆盖所选运行包和一次旧版回退。

旧固定启动器在 40 秒后结束运行包，未传入时限时，新运行包沿用单次 35 秒检查。旧运行包忽略新字段。两端都升级后才启用新策略。签名、版本选择、回退及平台错误码保持不变。详见[部署与排障](../../docs/operations/deployment.md#本地原生工作台接入)。

## 登录时启动

`pair` 和 `resume` 首次在线后从真实终端询问，避开已用于传递配对码的标准输入。实例目录的 `autostart.json` 记录是否已回答及上次确认的状态。判断开关以当前用户的操作系统设置为准。`toggle-autostart` 是非幂等操作，按实例互斥，读取后设置目标值并复核，失败不重放。控制台不会远程下发此操作。

系统启动项只执行本地 `login`，携带安装路径、平台、工作台标识和绑定实例标识。启动前和监督进程读取身份时分别核对实例。监督进程沿用现有锁和断网重连。登录启动的进程连续三次收到结构化 401 `INVALID_PROOF` 时退出，避免离线期间已被换绑的旧机反复申请连接。临时网络错误不计入此次数。详见[操作与升级](../../docs/operations/deployment.md#本地原生工作台接入)。

签名运行包的底座指纹沿用 1.0.0 锁文件格式。计算指纹时仅将锁文件中本包自身的两个版本字段归一到初始值，保留实际依赖、Node 和原生 DSH 版本。分发文件的完整性校验仍使用原始字节摘要。

## 启动失败日志

[固定启动器](src/supervisor/startup-log.mjs)在数据目录的 `Logs` 下写入 `startup-*.log`，每次启动最终失败写一份，包含当次自动重试。只清理符合自有命名规则的旧文件，默认保留 10 份。控制台和平台协议仍使用原错误码，不接收日志、文件名或新增字段。CLI 从本机状态读取生成的文件名，校验名称和文件存在后才在失败提示末尾显示绝对路径。运行包仍在各实例的 `run` 目录保留最近成功和失败的 `startup.json`、`startup-failure.json`。

固定启动器通过 IPC 的 `startupLogApi: 1` 告知运行包可将 DSH 标准错误传入专用管道。启动时仅在内存暂存最后 32 Ki 个 UTF-16 代码单元，按白名单重建错误摘要和堆栈位置。启动结束即清空缓冲区。禁止写入原始进程输出、登录地址、命令参数、环境变量或异常对象。写入失败不阻断回退和手动恢复。见[启动日志测试](src/__tests__/startup-log.test.mjs)。

## 语言与诊断

发布命令 `build-release.mjs` 失败时输出稳定错误码和安全英文诊断。面向用户的启动器终端按每次调用的 `LC_ALL`、`LC_MESSAGES`、`LANG` 顺序取首个非空值。缺省时 Windows 引导使用系统界面语言，macOS 引导读取系统区域设置，Linux 回退中文。英语及其地区变体使用英文，中文及其他语言使用简体中文。已运行的监督进程返回结构化状态，因此可以切换终端语言后重新查询，无需重新配对。

命令成功退出码为 0，操作失败为 1。正常查询结果写入 stdout，操作错误及安装进度写入 stderr。查询成功即使发现工作台离线或上次更新失败也返回 0。`self-check` 成功时无输出。PowerShell 直接执行脚本时失败退出。在交互式 ScriptBlock 中，启动器已经打印失败提示时保留 `$LASTEXITCODE` 和当前终端，避免重复抛出异常。

| 入口 | 原因、信号与处理 | 验证 |
| --- | --- | --- |
| [引导脚本](bootstrap/)和[嵌入式安装器](src/install/bootstrap-install.mjs) | Node 未安装时脚本自行选择语言。下载、大小、摘要、解压、依赖和自检分阶段提示。安装器随两个脚本嵌入，不需要已安装的语言包。禁止转发 npm、tar 和 PowerShell 子进程原始输出 | [发行包与安装失败](src/__tests__/bootstrap.test.mjs)、[Windows 权限和参数](src/__tests__/windows-bootstrap.ps1) |
| [CLI](src/cli.mjs) 的 pair、resume | 配对码经标准输入传递。签名、代次、有效期和回执按设备协议处理。收不到回执时沿用原密钥和兑换编号恢复。只有经校验的 `REDEMPTION_NOT_FOUND` 进入无回执分支 | [配对与恢复](src/__tests__/pairing.test.mjs)、[独立 CLI](src/__tests__/launcher.test.mjs) |
| supervise、status、stop | 通过私有回环端口查询或停止进程。控制连接和续票的 403、`GENERATION_CHANGED` 仍停止重试。控制通道保留 revoked、replaced 区别。快速撤权通过父子 IPC 通知等待中的 CLI，并比对实例和绑定代次。错误提示不落盘，进程退出后离线状态不推断撤权原因 | [控制连接](src/__tests__/control.test.mjs)、[凭据续期](src/__tests__/credential.test.mjs)、[进程测试](src/__tests__/launcher.test.mjs) |
| 更新与回退 | 已签名运行包从现有选择记录读取操作阶段和错误码。status 只展示已知原因及失败、已回退摘要。旧监督进程或无签名版本缺少附加字段时仍可显示基本状态。诊断、更新和重启回执保持原机器字段 | [签名、旧版与回退](src/__tests__/runtime-package.test.mjs) |
| [直连交接](src/supervisor/direct.mjs)与原生流 | 仅 `lang=en` 选英文。区分 400、401、403、503 与未知错误。兑换只提交一次，确认在网络失败或 503 后最多补一次。确认请求的可选本机头 `X-Mothership-Language` 仅用于会话内新建流的提示，缺省中文，不参与鉴权或转发到平台。保留 `gateway/service-unavailable`、原生帧、已有会话存储键和授权宽限期 | [交接、直连和 WebSocket](src/__tests__/direct.test.mjs)、[中继路由](src/__tests__/channel.test.mjs) |

新增提示时，在 [messages.mjs](src/messages.mjs) 同时提供中文和英文完整句子。在 [diagnostics.mjs](src/diagnostics.mjs) 按来源、状态及已知码选择提示。[平台传输层](src/transport/platform.mjs) 校验 JSON、追踪字段和互斥信封。设备接口当前无需动态参数。禁止将响应正文、任意详情、命令参数、路径、令牌或进程输出插入消息。仅展示有效响应中的规范 UUID 请求编号。旧版、未知码、缺失字段与异常响应使用本地安全摘要。语言和文案不得参与授权、重试或版本判断。

固定启动器的词典随 tar.gz 和 ZIP 发布。签名运行包只允许 [runtime-format.mjs](src/install/runtime-format.mjs) 规定的文件，不能从中导入固定启动器词典、控制台包或其他未打包文件。更新启动器代码时发布新的不可变发行编号，已缓存旧版可继续使用原协议。

## 独立验证

在本包目录运行以下命令。构建测试需要 sh、tar、zip、unzip。Bun 模块测试还会验证签名更新、回退和原生进程夹具。

```sh
npm ci --workspaces=false --no-audit --no-fund
node src/cli.mjs self-check
node --test src/__tests__/autostart.test.mjs src/__tests__/login-items.test.mjs src/__tests__/bootstrap.test.mjs src/__tests__/credential.test.mjs src/__tests__/direct.test.mjs src/__tests__/launcher.test.mjs src/__tests__/startup.test.mjs src/__tests__/startup-log.test.mjs
bun test src/__tests__
```

在 Windows 上分别用 Windows PowerShell 5.1 和 PowerShell 7 运行 `./src/__tests__/windows-bootstrap.ps1`，再用清单指定的 Node 运行 `node src/__tests__/windows-runtime.mjs` 和 `node src/__tests__/windows-login-items.mjs`。后者会为当前用户创建随机命名的临时计划任务，校验读取、刷新和删除，任务仅指向空脚本。发布前用隔离目录和测试平台核对三端实际引导命令、中英文输出、退出码、制品校验与自检。Windows 中文终端还应核对首次提问及回答后的提示均可正常阅读。
