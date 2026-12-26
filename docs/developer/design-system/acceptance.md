# 视觉验收

[Agent 入口](README.md) · [视觉基础](foundations.md) · [页面模式](patterns.md) · [组件索引](components.md)

先确定受影响的页面、组件和状态。日常修改共享 UI 时核对手册及至少一个真实调用页面。改业务页时验证对应路由和涉及的浮层。手册运行内存数据，无法证明真实后端授权、保存和工作台连接成功。

## 全站改造验收

[#8 与 #86](../../design/console-redesign.md) 按[完整页面清单](../../design/console-redesign.md#页面清单)逐页验收，包含公共界面、动态扩展的宿主界面和各页浮层。每页都要在内置深绿与实际母舰主题包下复核。组件手册里的插画样本用于调试布局，不能代替母舰包和真实路由。

1. 固定账号、组织、权限、数据与视口，记录改造前的入口、请求和结果。按确认稿检查两套主题的层级、主次操作、桌面与手机布局、浅色、深色与跟随系统、中英文即时切换。逐项核对下方检查清单，覆盖正常、加载、空态、无匹配、无权、报错、修正、保存、取消和恢复。
2. 用同一组组织、账号与授权数据并排检查模型、Skill、MCP、定制 Agent。核对组织选择、已授权范围、待新增和撤销、变更复核、保存与取消反馈，记录各资源原有的业务差异。打开确认框再切语言或主题，核对操作对象、按钮及后果说明仍来自宿主。
3. 对照改造前后的请求路径、参数、次数、权限拒绝、写入结果和恢复过程。检查空闲、自动选中、调整视口、切换主题与语言时没有新增业务请求或重复提交。保留路由、筛选、页码、选择、草稿和会话。单独记录[主题请求与存储开销](../../design/console-redesign.md#请求与存储)。
4. 验证登录公开字段、品牌优先级、预览隔离、账号切换、停用、同键换版和回退。对比首次加载与连续聚焦的响应体积。检查宿主和插件各自的中英文，在旧清单带布局或文案时拒绝安装。云端和本地另按[工作台升级矩阵](../../operations/console-extensions.md#试用主题升级与工作台兼容)验证。

按路由和场景记录结果。证据可以合并相同环境的截图或请求记录，并注明每份证据覆盖的组合。缺少实测的组合标为未验。

| 路由、视图与浮层 | 设计稿版本、组件或手册示例 | 主题版本、模式、语言与视口 | 身份范围、数据与操作 | 预期与实测、请求差异 | 证据与未验项 |
| --- | --- | --- | --- | --- | --- |
| 待填写 | | | | | |

## 检查清单

| 维度 | 复核方式 | 通过条件 |
| --- | --- | --- |
| 几何与排版 | 并排看相同状态，核对浏览器计算样式、元素矩形与[角色表](foundations.md#形状和层次) | 同类型标题、列表与摘要对齐。卡头与正文连接处无圆角缝隙。选中描边不推挤行。长说明不压主操作 |
| 身份与外观 | 深绿、插画示例，浅色、深色、自动。涉及品牌时增加长企业名、缺标志、亮色主色 | 品牌优先级正确，缺图仍能完成任务。浮层跟随配色，文字、状态和焦点对比可读 |
| 布局 | 1440×900、1280×720、768、390、320。修改断点时加测 760/761、879/880、1000/1001 两侧 | 页面无横向溢出，表格或代码区可内部滚动。抽屉底部操作、确认框、软键盘下输入和返回路径都可达 |
| 语言与数据 | 中 → 英 → 中，短名称、长 ID、加载、空库、无命中、只读、撤权、失败与恢复 | 切换保留筛选、选择、输入和草稿，不重放写入。禁止把错误画成空库，敏感信息不出现 |
| 键盘与辅助技术 | Tab、Shift+Tab、Enter、Space、Escape、输入法合成、读屏、200% 缩放、减少动画 | 焦点可见，关闭最上层后回到原入口。状态有文字，图标有动作名。常用触控入口优先给足 44×44 命中区，小屏不得只有悬停入口 |
| 对象与操作 | 切换页签、视口、导航折叠、详情与编辑，再尝试取消和保存 | 主操作不漂移。当前对象、标题和操作目标一致，未保存输入有保护，保存结果和重试对象正确 |

## 从仓库根运行

```sh
bun run typecheck
bun test packages/ui/src/__tests__ app/web/src/__tests__/ui-geometry.test.ts app/web/src/__tests__/resource-browser.test.tsx
bun run --cwd app build:web
```

`typecheck` 包含 `check:ui`、`check:i18n` 和 `check:api`。`check:ui` 扫描硬编码颜色、固定色标签、重复的 `ConfigProvider`、控制台应用壳/共享 UI/业务包中写入圆角的非零像素常量或行内数值（含多值与逻辑属性）、功能包直接从 `antd` 导入 `Drawer`、表单静态 `message: t(...)` 以及业务包外投 `box-shadow`。它不能识别所有计算和间接写法，也不能代替实物复核。

安装 agent-browser 和 Chrome 后，按影响范围运行浏览器回归。下列构建产物测试自行提供数据。

| 改动 | 命令 |
| --- | --- |
| 品牌、明暗、外观菜单、主题慢响应下的登录与账号切换 | `bun app/web/src/__tests__/appearance.browser.mjs` |
| 授权搜索与复核、写入拒绝后手动重试、冲突请求次数、列表和 MCP 摘要刷新失败 | `ILLUSTRATED_THEME_ZIP="$out/orbital.zip" bun app/web/src/__tests__/permissions.browser.mjs` |
| 工作台到期、启动中重连、清理状态和本地设备入口 | `bun app/web/src/__tests__/cloud-dsh-update.browser.mjs` |
| 页头、页签、主操作 | `bun app/web/src/__tests__/model-gateway.browser.mjs` |
| 全部内置路由与主题切换 | `ILLUSTRATED_THEME_ZIP="$out/orbital.zip" CONSOLE_SCREENSHOTS="$out/pages" bun app/web/src/__tests__/console-pages.browser.mjs`。使用匹配当前 SDK 的母舰包，构建产物配合内存接口，覆盖两种宽度、语言、明暗与两套主题 |
| 主题管理与扩展导航 | `bun app/web/src/__tests__/extension-navigation.browser.mjs` |

验证真实主题时，外观测试可用 `STANDARD_THEME_ZIP` 替换默认主题，或用 `ILLUSTRATED_THEME_ZIP` 替换自选主题。模型网关测试只使用后者，并检查导航和组织图标，交付包另按[主题验证](../theme-extension.md#验证)核对。

## 手册与截图比对

一个终端运行 `WEB_PORT=5278 bun run --cwd app dev:web`，浏览器打开 `http://127.0.0.1:5278/design.html`。也可改用空闲端口并同步下方命令。在另一个终端从仓库根运行以下采图命令。

```sh
export WEB_PORT=5278
out=$(mktemp -d)
DESIGN_SCREENSHOTS="$out" bun app/web/src/__tests__/design.browser.mjs
echo "$out"
```

不设输出目录也会检查真实 DOM，包括卡片、内嵌、代码块、控件、表格、字号、间距、紧凑页头、手机详情和草稿保护。截图前等待字体、图片及过渡完成，固定循环动画进度。固定同一浏览器版本、字体、操作系统、时区、缩放和示例数据。用可信的已评审截图目录作为 `DESIGN_BASELINE`，将本次结果写到独立目录，保留原基准。

```sh
export WEB_PORT=5278
out=$(mktemp -d)
DESIGN_SCREENSHOTS="$out" DESIGN_BASELINE="${DESIGN_BASELINE:?set a reviewed directory}" \
  bun app/web/src/__tests__/design.browser.mjs
```

对每个场景用 `agent-browser diff screenshot` 比较同名 PNG，颜色距离阈值 0.1。尺寸变化、文件缺失或未通过比对都会失败。打开输出目录的 `*.diff.png` 和原图，先确认数据、滚动、焦点和环境相同，再判断变化是否符合需求。不要通过放大阈值或批量重录掩盖偏差。新场景先审阅截图，再选为后续基准。

[Console visual review](../../../.github/workflows/console-visual.yml) 在相关 PR 上运行几何、组件及手册回归，上传 `console-screenshots` 制品，保留 14 天。仓库变量 `CONSOLE_VISUAL_BASELINE_RUN` 可指定 PR 自动比对的已评审工作流运行编号。基准只选受信任、成功且已人工复查的同仓库运行，制品到期前应复查并更新编号。手动运行可用同仓库 `baseline_run` 覆盖，下载该次制品做截图比对。未指定时仅执行断言和采图。历史制品过期后可在已确认的版本重拍并复核。自动测试不能替代真人读屏、真机和品牌审阅。

## 交付记录

记录受影响的页面与数据状态、主题与模式、语言与视口、实际操作、预期与实测、截图或差异位置、自动检查结果、未验事项。区分示例数据、真实登录环境和真机。若只验证了截图可重复生成，明确写明尚未与已评审版本比对。
