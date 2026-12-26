---
name: mothership-console-plugin-development
description: 在独立企业仓库开发、审查、打包或升级 Mothership 控制台扩展，处理控制台页面、企业目录与知识库策略、只读资源、部署品牌和静态视觉主题（控制台、登录页与受管工作台）。原生 DSH 应用、工作台插件投稿与 Bundle 审核使用 mothership-plugin-development。
---

# 开发 Mothership 控制台扩展

先看目标安装入口。「管理 → 控制台扩展 → 扩展管理」接受本 Skill 的 ZIP。成员在 DSH 安装的应用走原生插件流程。若任务是平台新增扩展点，先说明现有契约缺什么，不在企业包里引用平台源码或访问内部表。

## 先判断是否为主题

- 改企业名称、Logo、固定登录标题和说明或深绿品牌主色，走 `appearance`。需要独立明暗色板、尺寸、字体、插画、图标或工作台舷窗，走 `contributes.theme`。两者都需要时分包。扩展自有文案仍走 `locales` 和 `useText()`。
- 主题仅声明静态视觉数据。导航、按钮、工具栏、抽屉及页面布局由宿主维护。控制台、DSH 和各插件使用自己的译文。
- **纯主题任务走这条路径即可**。先读目标主仓的[主题扩展规范](../../docs/developer/theme-extension.md)，把[最小示例](../../examples/console-extensions/minimal-theme/)两个 TS 文件复制到插件仓库，换键与版本。保留本地静态导出，不导入宿主 SDK，不加业务或代码入口。明确是否启用 `targets.login`、`targets.workbench`，舷窗需 `scene`。
- 从主仓打包，按[验证](../../docs/developer/theme-extension.md#验证)用实际 ZIP 测试外观，再按素材选择专项测试。提交给使用者时附 ZIP、SHA-256、版本、素材授权、适用终端、实际验证和未验项。安装或换版按[主题安装与恢复](../../docs/operations/console-extensions.md#主题安装与恢复)执行。下方业务入口、权限与服务端流程仅适用于其他类型扩展。

## 错误处理

先读[业务错误码与公开参数](../../docs/developer/development.md#business-errors)、[失败展示](../../docs/developer/ui-guidelines.md#failure-display)和[扩展兼容规则](../../docs/developer/console-plugin-development.md#错误与兼容)。按目标宿主契约版本复核。宿主错误保留状态、稳定码和请求编号，扩展自有失败遵循操作声明，由客户端按码提供本地文案。服务端禁止根据语言选择错误消息，SDK 打包命令输出稳定错误码和安全英文诊断，禁止透传异常和密钥。重试与鉴权按协议判断，不匹配中英文提示，不因切换语言重放写入。测试旧包、拒绝、停用、代次变化及未知码。

## 从主仓构建

确认目标宿主契约版本。参照 examples/console-extensions，在 extension.ts 中从 @mothership/console-sdk 导入 defineExtension 和 z，默认导出声明。稳定包键、名称、版本、host: "^2"、entry 和 contributes 分开声明。不安装独立 SDK 或 CLI，不手写交付 JSON。格式 1 需迁移并递增包版本，不直接加载。页面通过 useText() 跟随宿主语言。功能和服务声明不等于实际绑定。

## 先决定入口和数据归属

- 先检查宿主是否支持清单中的新扩展点。`area: "work"` 把页面放到工作区，省略分组时显示为一级入口；默认 `manage` 为管理区。工作区只绑定自定义分组。`slots` 统一声明 `at`、键、标题及可选的 `order`、`icon`、`access` 和 `requires`。顶栏 `header.actions` 和账号菜单 `account.menu` 打开无参数抽屉，知识库详情 `knowledge.detail.tabs` 仅接收 `{ knowledgeId }`。
- 页面、挂载项、操作分别声明 `access`。`authenticated` 允许无组织的登录账号；`organization` 要求有效成员；`organizationAdmin` 还要 `organizationExtension.manage`；缺省 `platform` 保持 `extension.read`。任何声明都不能绕过宿主最低权限，知识库页签始终要求平台 `extension.read` 和 `knowledge.read`。组织操作只信任宿主验证的 `actor.organizationId`、`actor.memberId` 和 `actor.generation`。业务输入用 POST，配置按操作范围隔离；PUT 仅限平台操作，额外要求 `extension.configure`。
- 管理区普通页省略 `group` 进入控制台扩展，资源默认进入资源管理。`group: null` 为独立入口。已有分组键是 `organization`、`resources`、`extensions`。新增组时设置 `"groups":[{"key":"analytics","title":"分析","order":300}]`，条目用 `"group":"analytics"`。共享键在各包重复声明一致的标题、图标和顺序。不要覆盖内置组、嵌套分组或写入任意路由。
- 使用平台发布、授权与 Agent 固定版本时，声明 `resources[]`，让平台按类型生成独立页面。自定义管理界面可将 `resources[].pageKey` 绑定本包唯一页面。沿用资源标题、位置和版本语义，同时校验页面权限。绑定不会生成管理 API。
- 保存即生效的业务只需普通页，可设 `"group":"resources"`。通过声明的操作对接自有后端，自行校验主体、归属与访问权。不要声明虚构的无版本字段，也不要承诺自动获得平台 ACL 或工具调用。
- 验证已安装包的页面书签 `/extensions/{安装ID}/{页面键}`、资源书签 `/extension-resources/{包键}.{资源键}`、无权限直达、分组冲突与停用后的空组隐藏。

## 按需求添加贡献

- **品牌（`appearance`）**。用于部署级企业品牌：`name`、`title`、`loginHeading`、`loginCopy`、`logo`、`favicon` 和 `loginBackground`（图片只用 PNG data URL），`preset` 选 forest、ocean 或 plum，也可只填 `primary` 六位十六进制色。品牌全实例公开，保留明暗偏好，可与其他扩展能力同包。
- **页面与挂载项**。`web.mjs` 命名导出 `register({React,ui,api})`，返回 `{pages:{键:组件},slots:{键:组件}}`。用宿主 React.createElement 和 ui 的 Button、Input、Alert、Space、Card、Typography、Form，视觉与间距遵循[品牌与视觉基础](../../docs/developer/design-system/foundations.md)和[页面模式](../../docs/developer/design-system/patterns.md)（复用 `--ms-*` 变量与语义状态，不写死色值或像素圆角）。根据 `api.canCall(key)` 显示写入口，调用 `api.call(key,input?,signal?)`。后台仍须验证权限，不信任页面传入的账号、组织和资源归属。
- **流式操作**。只给 POST 声明 `stream:true`，服务端用异步生成器逐段返回符合 `output` 的对象，页面用 `for await (const part of api.stream(key,input,signal))` 消费。限时 5 分钟，空闲 60 秒断开，累计数据帧上限 4 MiB。不重放失败请求。自定义进度无需模型；模型用途必须显式填写 `stream: true` 或 `stream: false`，至少一个为真时才提供 `models.stream`。使用 `models.chat()` 或迭代 `models.stream()` 的 `{content}` 还需清单声明 `models`、管理员授权和独立预算。
- **跨扩展服务**。用 `services.provides` 和 `services.consumes` 共享契约。普通操作按 `services.别名.方法` 调用；流式操作不开放代理。可选依赖可能被关闭，后台任务须逐个检查方法授权。多实现按调用方和别名选择，重启失败不自动切换实现或拉起历史 ZIP。参见[服务契约与调用](../../docs/developer/console-plugin-development.md#服务契约与调用)。
- **定时任务**。声明 `capabilities.scheduler` 用途与任务清单，在 `activate()` 返回同键 `schedules` 处理器，不私建定时器。任务无用户身份，配置只读，模型和文件仍需包声明与授权。响应 `signal` 并等待全部操作退出。参见[任务契约](../../docs/developer/console-plugin-development.md#定时任务)。
- **文件存储**。在 `capabilities.storage` 分空间声明用途、权限并用 `storage` 指定空间后服务端操作可用 `storage.read/readBytes/exists/list`，POST 和 PUT 还可用 `write/delete`。普通读写单文件最多 16 MiB。契约 2.1 操作显式声明 `transfers: true` 后可申请上传和下载票据，由宿主处理最大 256 MiB 的上传。票据不是授权，下载须携带原入口的有效身份。版本切换和重装不回滚文件；自行维护数据格式兼容和用户、组织间的访问控制。
- **MCP 文件**。契约 2.2 仅支持 `storage: { space, readAll: true }`，必须声明读权限和功能依赖。用 `list(directory?)` 筛选、`createDownloadTicket(path)` 逐个签票。不同受众的数据分空间存放；已有草稿或历史版本的资源键不能更改文件范围，改用新键并独立授权。禁止写入、删除和上传；未声明文件空间或使用表单入口均不提供文件代理。见[只读文件](../../docs/developer/console-plugin-development.md#mcp-资源的只读文件)。
- **运行时**。每个含服务端入口的安装独占一个常驻 Bun 子进程。宿主按调用授权，不继承宿主密钥；不得跨调用缓存凭据、代理和用户数据。所有异步操作在返回前等待完成并响应取消。进程异常会自动恢复，不重放请求。不是文件或网络沙箱，只安装可信代码。
- **API**。`contributes.operations` 使用严格 Zod 对象声明输入输出，GET 不传输入。`server.mjs` 命名导出 `activate({installationId})`，返回 `{handlers:{键:函数},resources:{键:函数},dispose?}`，只保留用到的项。激活期不写业务数据。使用 SDK 的 `/server` 与 `/web` 类型入口核对签名。
- **配置**。`config` 按字段声明 title、type、scope、apply。平台、组织、用户独立，secret 不回显。handler 接收 `{actor,input,config,secrets,signal}`。`await config.read()` 返回 revision、values、configured。同一次调用的配置和密钥使用同一修订。PUT 调用 `await config.update(input.revision, patch)`。服务端按实际归属声明并用 `await secrets.get(key)` 读取密钥：平台操作和定时任务仅读平台密钥，`authenticated` 仅读当前用户密钥，`organization` 和 `organizationAdmin` 仅读当前组织密钥。不为跨范围访问把用户或组织密钥提升到平台；密钥不得进入清单、日志、响应或工具参数。`requires` 只能收紧对应范围内的动作，不能替代资源授权。
- **目录与范围**。声明 `"directory":true`，需要约束知识库再加 `"knowledgePolicy":true`。此包不声明 config。管理员在「组织与访问 → 企业目录」导入完整快照，显式映射用户、组织、部门与组，使用递增 revision 和 expiresAt。在知识库授权与引用中预览并确认策略。策略只能收窄已有 ACL。组织关系与角色由平台管理。
- **只读资源**。例如 `"resources":[{"key":"report","title":"报表","protocol":1,"fields":{"title":"标题"},"inputs":{"period":"周期"},"tool":"report","description":"生成报表"}]`。在 `resources.report({definition,input,signal})` 中用冻结的 definition 和本次 input 返回文本。限制为每类一个只读工具、每张表单最多 16 个必填字符串、10 秒、65536 字符。工具语义变化要更新 protocol。验证直接调用与 Agent 分别使用当前和固定版本。

## 验证和交付

执行 `bun run extension:pack <扩展目录>` 得到 `extension.zip` 与 SHA-256，完整 ZIP 最大 64 MiB。使用大包时确认主仓构建器 和目标控制台均支持该上限。可用 `import { unpack } from "@mothership/console-sdk"` 复读字节。检查清单、角色要求和实际入口一致，测试超时、非法输入、卸载清理及密钥不回传。宿主还会校验品牌、工具和权限。

在获授权的测试部署确认来源、摘要与权限后上传，重启控制层，分别用有权和无权账号核对菜单与直调。服务端代码与宿主同权限，页面同源。没有安装权限时交付包、摘要和验证步骤，说明未执行的环境测试。

升级时旧页面提交应得到 409，刷新后重试。安装、换版、回退和启停在重启后生效；停用生效后原 API 返回 404。检查目录过期、冻结和撤权会拒绝使用。遇到版本不兼容，核对 host 范围、capabilities 和入口，适配后递增版本。卸载移除 ZIP，保留安装身份、加密配置、企业数据及资源授权，撤销模型授权并清零扩展预算。重装必须重新提交可信包并核对配置和协议，不能假设同键就能恢复；验证取消信号和 `dispose()`，不保留私有计时器。无法正常启动时由运维设置 `MOTHERSHIP_EXTENSIONS_SAFE_MODE=true` 跳过外部代码。交付时说明版本、信任边界、实际验证和回退方法。
