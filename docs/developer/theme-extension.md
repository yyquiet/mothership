# 主题扩展规范

[深绿（Forest）](../../packages/ui/src/theme.ts)是内置默认主题。`forestTheme` 使用与扩展相同的 `ThemeContribution`，可作为字体、尺寸和色板的参考。内置主题随宿主交付，保留部署品牌调色，通过保留键 `builtin:forest` 参与策略选择。自定义主题应使用独立的扩展键。

外部主题 ZIP 由「控制台扩展」安装、启停和选版。管理员决定平台默认及允许自选的范围。成员的选择按账号生效。已运行主题间可以直接切换，安装、升级和停用按[扩展重启流程](../operations/console-extensions.md#主题安装与恢复)生效。

| 使用端 | 生效条件 | 可取得的内容 |
| --- | --- | --- |
| 控制台 | 有效的个人选择或平台默认 | 完整静态视觉数据。无有效外部主题时使用按部署品牌调色的深绿 |
| 登录页 | 平台默认显式开启 `targets.login` | 公开色板、字体和尺寸。无图片、账号偏好或候选目录 |
| 受管云端、本地工作台 | 有效主题显式开启 `targets.workbench` | [原生外观插件](../../packages/dsh-integration/README.md#受管主题)映射明暗色板、字体和可选的 `scene`。保留原生布局、语言同步与插件译文 |
| 独立导出应用 | 导出时 | 保留已有品牌快照，不接收平台主题 |

主题作者维护配色、字体、尺寸、插画和图标。每个业务页面确定自己的布局，导航、操作入口、按钮主次、工具栏和抽屉随宿主发布。控制台、扩展和工作台分别维护中英文。部署方可通过原品牌字段 `loginHeading`、`loginCopy` 设置固定登录标题和说明。宿主负责[账号解析、权限、代次和回退](../arch/console-extensions.md#视觉主题解析)、[共享组件、无障碍和业务交互](ui-guidelines.md#主题组件与开发手册)。主题不提供页面代码，不更改资源授权、路由或读写行为。原生 DSH 应用仍按[工作台插件投稿](../arch/system-resources.md#dsh-插件投稿)交付，基础主题无需额外上传 DSH 插件。

需要为受管工作台提供配套装饰时，单独发布 DSH Bundle（`.tgz`），保留原主题 ZIP 和选择流程。工作台插件通过[受管主题事件](../../packages/dsh-integration/README.md#受管主题)核对 `themeKey` 和投影版本。仅在两者匹配时应用专属装饰。主题键缺失、变更或插件停用时清理装饰。插件启用期间，操作入口、工具栏、对话框及其状态独立于主题，切换外观时保留会话、选择和草稿。

## 最小示例与打包

从目标版本的 Mothership 主仓复制[最小示例](../../examples/console-extensions/minimal-theme/)中的 `extension.ts` 和 `theme.ts` 到插件仓库 `mothership-plugins-console/console-extensions/<新主题>/`。这两个文件只依赖彼此。主仓提供打包 CLI，不要求插件仓库安装 SDK 或引用宿主源码。

1. 修改 `extension.ts` 的扩展键、名称和版本。从示例的两套完整色板和尺寸开始，先验证基础配色，再添加静态素材。
2. 在 `standard.assets` 中设置 `scene`。要在受管工作台显示插画，同时启用 `targets.workbench`。
3. 只对可信源码运行打包。构建机会加载 `extension.ts`，运行中的宿主只接收静态数据。用目标版本的主仓根目录执行下方命令，替换主题源码目录。

```sh
bun install --frozen-lockfile
src=/abs/path/to/console-extensions/acme-aurora
out=$(mktemp -d)
bun run extension:pack "$src" "$out/theme.zip"
```

### 源码声明

以下入口可搭配最小示例的 `theme.ts` 直接使用。

```ts
import { standard } from "./theme";

export default {
  key: "acme-aurora",
  name: "Aurora",
  version: "1.0.0",
  host: "^2.2.0",
  contributes: { theme: standard },
} as const;
```

- `key` 匹配 `^[a-z][a-z0-9-]{0,63}$`，不能是 `Object.prototype` 自有属性名（如 `constructor`）。内置深绿使用含冒号的保留键 `builtin:forest`，不会与自定义主题重名。
- `name` 去除首尾空白后为 1–120 字符。`version` 使用规范 SemVer（最长 64 字符，如 `1.0.0`）。`host` 必须匹配当前宿主契约 `2.2.0`（最长 128 字符，建议使用 `^2.2.0`）。这两个版本与 `themeApiVersion: 1`、ZIP 格式 2 分别维护。
- 顶层还可选填 `author`（1–120 字符）、`description`（1–500 字符）、`changelog`（最多 65536 字符）和空 `entry: {}`。`contributes` 只能含 `theme`。禁止混入部署品牌 `appearance`、页面、操作、配置、资源、Web 或服务端入口。主题与其他扩展不能通过升级、回滚或重装复用同一安装身份。
- CLI 输出 ZIP 路径和 SHA-256。格式 2 的主题 ZIP 只含 `manifest.json`（声明位于 `manifest.theme`）和 `contracts.json`（空操作与服务契约）。同键同版不同摘要会被拒绝，内容变更要升版。保留每个发布版本的 ZIP 和摘要用于回滚。

## 视觉声明

`contributes.theme` 必须包含数字 `themeApiVersion: 1` 以及 `light`、`dark`、`metrics`。各层均拒绝未知字段，色板和尺寸不会从内置主题补齐。[SDK 声明](../../packages/console-sdk/src/theme.ts)是校验依据。

| `themeApiVersion: 1` 字段 | 值和边界 |
| --- | --- |
| `light`、`dark` | 两套独立的完整 35 键语义色板，使用 `#` 加六位十六进制数字 `#rrggbb`。每套须满足下方 26 组 ≥ 4.5:1 对比度校验 |
| `metrics` | `font` 仅 `"system" \| "sans" \| "serif"`；像素值 `fontSize` 12–20、`headingSize` 20–40、`controlHeight` 30–56、`spacing` 8–32、`radius` / `cardRadius` / `selectionRadius` 0–24 |
| `assets` 可选 | 最多 18 个可选键，仅内嵌标准单行 Base64 PNG / WebP Data URL，单图最长边 ≤ 2048 px，总像素 ≤ 16,777,216，全部资产解码总计 ≤ **1 MiB**（1,048,576 B） |
| `targets` 可选 | `{ login?: boolean, workbench?: boolean }`，默认关闭。登录不接收主题图片，工作台只接受 `scene` 图片 |

[宿主](../../packages/ui/src/theme.ts)按[形状和层次](design-system/foundations.md#形状和层次)计算以下值，不要额外写进清单。

| 来源 | 派生值 |
| --- | --- |
| `cardRadius` | 内嵌 `--ms-inset-radius = max(0, cardRadius - 4)`，代码 `--ms-code-radius = max(0, cardRadius - 8)`。方角主题两者都为 0 |
| `spacing` | 筛选间距 `round(spacing / 2)`，表格单元格纵向内边距 `round(spacing * 0.7)`，抽屉底栏纵向内边距 `round(spacing * 2 / 3)` |
| `controlHeight` | 大控件 `controlHeight + 11`，小控件 `max(1, controlHeight - 8)`，菜单行高 `controlHeight + 6` |
| `font` | 选择本机字体栈，代码另用宿主提供的 `--ms-font-mono` |

### 语义色板

`light` 与 `dark` 均须显式声明下列全部 **35 个色键**（严格对象，缺键或未知键均拒绝）：

| 分组 | 必填色键 | 宿主消费方式与注意项 |
| --- | --- | --- |
| 主色与交互 | `brand`、`brand-hover`、`brand-active`、`on-brand`、`link` | `brand` 用于主按钮与品牌装饰，`on-brand` 同时作为主按钮和危险按钮文字。`link` 控制链接、焦点环、选中资源行高亮和选中行箭头 |
| 侧栏与品牌底 | `forest`、`forest-raised`、`forest-selected`、`on-forest`、`muted-on-forest`、`accent`、`on-accent` | 侧栏、移动抽屉与登录品牌区底色及前景；`accent` 用于深底选中态和文本选区高亮（配 `on-accent`） |
| 画布与文字 | `paper`、`surface`、`subtle`、`field`、`ink`、`muted`、`placeholder` | `paper` 整页底、`surface` 面板/卡片、`subtle` 辅助底与默认标签、`field` 输入框与深色表头；`ink` 正文、`muted` 次要说明、`placeholder` 占位提示 |
| 边框与开关 | `border`、`divider`、`switch-track`、`switch-track-hover`、`switch-thumb` | `border` 控件外框、`divider` 区域/表格分隔线；开关滑块与轨道在两种模式下均应保持 ≥ 3:1 辨识度 |
| 语义状态 | `success`、`warning`、`error`、`error-hover`、`error-active`、`info`、`warning-bg`、`error-bg`、`info-bg` | 危险按钮填充用 `error / error-hover / error-active`（文字用 `on-brand`）；提醒面与浅底状态标签用 `warning-bg / error-bg / info-bg` |
| 插画、轨道与蒙版 | `orbit-line`、`orbit-dot` | 登录轨道、档案装饰及图标使用的语义颜色 |

### 着色与对比度

- **插画场景始终取 `dark` 色板**：插画页头（`PageHeader`）、叠放顶栏与档案卡片头部的 `--ms-scene-*`（`paper / surface / ink / muted / brand / on-brand / brand-hover / orbit-line / success / warning / error`）在**浅色和深色模式下都取 `dark` 色板**。若使用插画页头或档案卡片，务必保证 `dark` 完整可用。
- **SDK 强制校验的 26 组对比度（`light` 与 `dark` 各自 ≥ 4.5:1）**：
  - `ink` 对 `paper`、`surface`、`field`、`subtle`、`warning-bg`、`error-bg`、`info-bg`（7 组）
  - `muted` 对 `surface`、`field`、`paper`（3 组）；`placeholder` 对 `field`、`surface`（2 组）；`link` 对 `surface`、`paper`（2 组）
  - `on-brand` 对 `brand`、`brand-hover`、`brand-active`、`error`、`error-hover`、`error-active`（6 组）
  - `on-forest` 与 `muted-on-forest` 各自对 `forest`、`forest-raised`（4 组）
  - `on-accent` 对 `accent`（1 组）；`accent` 对 `forest-selected`（1 组）
- **作者另行复核**。结构化列表或分级操作会用状态色写小字，底为 12% 状态色与 88% `surface` 的混合色。就绪项的警告、错误和信息值也会直接使用语义色。两种模式都要检查实际文字对比度 ≥ 4.5:1，开关滑块与两种轨道、焦点及必要图形 ≥ 3:1。叠图、透明蒙版和悬停状态需看实际渲染。

### 图片资产

所有图片均为可选装饰。不得在图片中放置操作和文案。每个用途只有一个位置，宿主不按记录 ID、序号或主题名分配图形及颜色。素材须有使用授权。

| 用途 | 允许的键 | 取图和回退 |
| --- | --- | --- |
| 通用场景 | `scene` | 页头和受管工作台共用。主体放在右侧，左侧为标题和操作留白，窄屏核对裁切。没有场景时仍可使用同一组操作 |
| 资源插画 | `model`、`agent`、`skill`、`mcp`、`organization`、`user`、`workspace` | 透明背景，留出边缘，缺图回退宿主图形 |
| 语义图标 | `brandEmblem`、`organizationEmblem`、`modelEmblem`、`skillEmblem`、`mcpEmblem`、`agentEmblem`、`userEmblem`、`moduleEmblem`、`workspaceEmblem`、`usageEmblem` | 透明度蒙版由宿主着色。企业 Logo 优先于品牌图标。缺少蒙版时使用宿主图标或省略装饰 |

**格式和预算**由 [SDK 图片校验](../../packages/console-sdk/src/theme-image.ts)和解码器执行。

- 每个值使用规范单行 Base64，前缀为 `data:image/png;base64,` 或 `data:image/webp;base64,`。宽和高各为 1–2048px。拒绝外链、SVG、动画、脚本、CSS、任意字体或布局树。
- 将每个键的 Base64 解码成 PNG 或 WebP 文件后累加字节数，相同图片在不同键下重复计入。总计最多 1 MiB（1,048,576 字节），另按每张图的宽乘高累加，总计最多 16,777,216 像素。上传和冷启动会完整验证图片，历史列表剔除图片，按摘要预览时才读取完整主题，最终选择再次检查契约、尺寸与预算。可先按场景 600 KiB、档案 260 KiB、行首与蒙版 120 KiB、余量 44 KiB 分配，各组可按需调整。建议先做一张通用 `scene`，再按预算补专图。
- PNG 只允许 `IHDR`、`sRGB`、`gAMA`、`cHRM`、`PLTE`、`tRNS`、`IDAT`、`IEND`。移除 `pHYs`、`iCCP`、文本、时间等其他块，并保持合法顺序和 CRC。
- WebP 仅限静态单帧 `VP8 ` 或 `VP8L`。`VP8X` 只允许透明标记位 `0x10`，尺寸与透明标记须和实际帧一致。有损透明图用 `ALPH`，无损图在 `VP8L` 内编码透明度。移除 EXIF、XMP、ICCP 和尾部多余字节。
- CLI 与宿主先校验结构和预算，再逐张真实解码。外部工具若直接使用同步 `pack` / `unpack`，需另行调用 `await verifyThemeAssets(manifest.theme)`。内嵌数据避免额外下载，Base64 会增加约三分之一体积，成员外观按生效制品摘要复用图片，机制见[主题解析](../arch/console-extensions.md#视觉主题解析)。

## 验证

在上方打包所用的同一终端、主仓根目录运行，先准备 agent-browser 和 Chrome。测试使用真实 ZIP、构建产物和内存接口，不安装主题、不改数据库。

```sh
bun test packages/console-sdk packages/console-extensions
bun run --cwd app build:web
STANDARD_THEME_ZIP="$out/theme.zip" bun app/web/src/__tests__/appearance.browser.mjs
```

`STANDARD_THEME_ZIP` 模拟平台默认和换号后的主题，`ILLUSTRATED_THEME_ZIP` 模拟成员自选。另一套外观默认用仓库样本。测试中的登录投影会去掉图片和目标字段。实际目标开关、授权及版本切换另在控制层集成测试中验证。

```sh
bun run check:i18n
ILLUSTRATED_THEME_ZIP="$out/theme.zip" bun app/web/src/__tests__/appearance.browser.mjs
ILLUSTRATED_THEME_ZIP="$out/theme.zip" bun app/web/src/__tests__/console-pages.browser.mjs
```

装饰素材专项用例分别使用带模型和组织图标蒙版的包、带 `scene` 的包。核对目录筛选、桌面与手机的操作入口和按需诊断。

```sh
ILLUSTRATED_THEME_ZIP="$out/theme.zip" bun app/web/src/__tests__/model-gateway.browser.mjs
ILLUSTRATED_THEME_ZIP="$out/theme.zip" bun app/web/src/__tests__/resource-links.browser.mjs
```

[组件手册](ui-guidelines.md#主题组件与开发手册)在开发服务器的 `/design.html` 展示内置主题和通用插画样本，不加载上述 ZIP。正式发布前在目标部署环境按[视觉验收](design-system/acceptance.md)复核以下项目。

- 登录与账号切换不泄漏图片或个人选择。无权限操作被拒绝，撤销自选、停用、重装和回滚后重新解析有效主题。
- 桌面和手机（320 / 390 / 768 / 1280 / 1440）验证中英文长文本、键盘焦点与读屏、减少动态效果、明暗模式、菜单与浮层。切换保留筛选、输入和授权草稿，不重放提交。
- 受管工作台（开启 `targets.workbench` 时核对新会话舷窗与色板映射）、仅有内置主题的环境和独立导出分别验证。检查缺图回退、主题撤回、不可用及安全模式下的恢复入口。
