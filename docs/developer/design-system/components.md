# 控制台组件索引

[Agent 入口](README.md) · [页面模式](patterns.md) · [视觉基础](foundations.md)

在 `/design.html` 搜索组件名。「基础与组件」展示动手示例和可展开的代码片段，模型、Agent、Skill、MCP 展示整页组合。下面链接定位类型与实现，业务只从[公开入口](../../../packages/ui/src/index.ts)导入。除特别标明外，组件来自 `@mothership/ui`。文字在渲染时用 `@mothership/ui/i18n` 的 `useT()` 获取。

## 页面与浏览

| 需求 | 组件与输入 | 使用边界与验证 |
| --- | --- | --- |
| 页面头 | [PageHeader](../../../packages/ui/src/components.tsx) 必填 `title`，说明 `description`，操作 `extra`，可选 `resourceType` | 资源类型按实际对象选。普通页省略类型，只有工作台入口使用宽幅 workspace。长标题、缺图、收起插画都要保留主操作 |
| 资源分栏 | [ResourceBrowser](../../../packages/ui/src/resource-browser.tsx) 传 `kind / label / items / renderItem / renderInspector`，可传 `toolbar / columns / emptyText / selection / pagination / loading / error` | 数据按稳定 id 定位。内部分页默认 10 条，传筛选后的集合。已由服务端分页的流水用普通表格，避免二次切片 |
| 行内容 | `ResourceRowContent` 传 `identity / scope / status`。`columns` 顺序一致 | 行选择由宿主按钮处理，不嵌入链接、输入和按钮。长文本换行时范围与状态仍可辨识 |
| 只读摘要 | `ResourceInspector` 需要 `kind / title`，可传 `classification / subtitle / status` | 正文和操作放入 `children`。需要从快速详情移交给抽屉或弹窗的按钮加 `data-resource-handoff` |
| 摘要章节 | `ResourceSection` 用 `title / extra / children`。`ReadinessList.items` 每项提供 `label / value / tone`。`ResourceActions` 用 `primary` 和次操作子节点 | 启用条件分项呈现。用同一组处理函数，页头创建与当前记录下一步分开。避免挂载两份编辑器 |

下例在已有 `rows`、`toolbar`、`status` 和 `actions` 的页面中使用。列定义、服务端能力和失败提示由业务提供。完整组合见 [Skill](../../../packages/skills/web/index.tsx) 与 [模型](../../../packages/models/web/model-access.tsx)。

```tsx
import { ResourceBrowser, ResourceInspector, ResourceRowContent } from "@mothership/ui"

<ResourceBrowser kind="skill" label="Skill" items={rows} toolbar={toolbar}
  renderItem={row => <ResourceRowContent identity={row.name}
    scope={row.scope} status={status(row)}/>}
  renderInspector={row => <ResourceInspector kind="skill"
    title={row.name} status={status(row)}>
    {row.description}
    {actions(row)}
  </ResourceInspector>}/>
```

不需要主从档案的常规管理页、记录表与对比表，按下列最小骨架组装：

```tsx
import { Alert, Button, Input, Space, Table } from "antd"
import { FailureText, PageHeader, StatusBadge, TableDateTime, WorkDrawer } from "@mothership/ui"
import { useT } from "@mothership/ui/i18n"

<div className="ms-page">
  <PageHeader title={t("...")} description={t("...")}
    extra={canCreate && <Button type="primary" onClick={openCreate}>{t("...")}</Button>}/>
  <div className="ms-toolbar">
    <Input allowClear value={query} onChange={e => setQuery(e.target.value)} aria-label={t("...")}/>
  </div>
  {error && <Alert type="error" showIcon title={<FailureText failure={error}/>}/>}
  <Table rowKey="id" loading={loading} dataSource={rows} scroll={{ x: 760 }} columns={[
    { title: t("common.name"), dataIndex: "name" },
    { title: t("common.status"), render: (_, r) => <StatusBadge tone={r.tone}>{t(r.label)}</StatusBadge> },
    { title: t("..."), width: 140, render: (_, r) => <TableDateTime value={r.createdAt}/> },
    { title: t("..."), fixed: "right", width: 140, render: (_, r) => <Space size={8} wrap>
      <Button type="link" onClick={() => openDetail(r.id)}>{t("common.view")}</Button>
    </Space> },
  ]}/>
  <WorkDrawer open={creating} title={t("...")} submitting={saving} onClose={close} onSubmit={form.submit}>{fields}</WorkDrawer>
</div>
```

## 工作界面

| 任务 | 入口和参数 | 要点 |
| --- | --- | --- |
| 新建、编辑、上传 | [WorkDrawer](../../../packages/ui/src/work-drawer.tsx) 传 `open / title / onClose / onSubmit / submitting` | 默认 560，复杂配置 720–900。底部固定，窄屏限制视口。使用带 name 的 Form.Item，表单自动追踪修改。非表单输入传真实 dirty |
| 查看详情或版本 | [SystemResourceDrawer](../../../packages/publications/web/resource-detail.tsx) 来自 `@mothership/publications/web`，传 `title / onClose / children`，按需传 `subtitle / status / actions` | 综合详情 1080。只读工具也可用 `WorkDrawer footer={null}`。进入编辑暂时隐藏详情，返回原记录、版本和页签 |
| 授权 | 同包 [OrganizationGrantDrawer](../../../packages/publications/web/organization-grant.tsx) 传 `api / path / entry / open / onClose`，成功通过 `onSaved` 刷新 | entry 固定资源与修订，复用范围和依赖复核。不得根据主题改变授权 |
| 需要确认后写入 | Ant Design `App.useApp().modal.confirm` 或 `Modal.useModal()` | 居中，说明目标、影响和恢复方式，明确动词。打开后可按 Escape 取消，关闭恢复焦点。动态标题和正文用 `translatedText`，避免长期保留旧语言 |

```tsx
<WorkDrawer title={t("common.edit")} open={open} submitting={saving}
  onClose={cancel} onSubmit={form.submit}>
  <Form form={form} layout="vertical" onFinish={save}>
    <Form.Item name="name" label={t("common.name")} rules={requiredTextRules()}><Input /></Form.Item>
  </Form>
</WorkDrawer>
```

`save` 失败保留草稿，成功刷新后直接关闭。表单必填与校验文案使用 `requiredTextRules()` 或 `translatedText()`，避免静态 `t(...)` 在切换语言后保留旧译文。自定义取消按钮使用 `footer={close => …}` 提供的关闭函数。领域自行拦截关闭时同步 `navigationDirty` 和 `navigationConfirming`。完整交互见[工作抽屉约束](../ui-guidelines.md#页面与组件)，可在[手册实物](../../../app/web/src/design/controls.tsx)只改状态后按取消测试。

## 信息、输入与反馈

| 组件 | 何时用、如何传参 | 验收重点 |
| --- | --- | --- |
| [Brand / BrandMark](../../../packages/ui/src/components.tsx)、[ThemeEmblem](../../../packages/ui/src/theme-emblem.tsx) | 品牌组合、已有字标旁的图形、语义装饰图标。图标传 `kind` 和 `fallback` | 企业标志优先，缺图有回退，图形不能代替动作名称 |
| `ResourceIcon` | 资源 `kind / id`，默认尺寸 40。资源行交给 ResourceBrowser 绘制 | 过滤、排序不换图，下载失败仍可辨识 |
| `StatusBadge` | `tone` 选 success / warning / error / info / neutral，子节点传译文 | 只有状态点不合格。独立状态分别显示，禁止共用一个“正常”掩盖未知结果 |
| [FailureText](../../../packages/ui/src/failure-text.tsx) | `failure` 传公开的结构化失败，可给安全 `summary` | 保留真实追踪编号。切换语言不重试，不把原始异常当正文 |
| [CalendarInput](../../../packages/ui/src/calendar-input.tsx) | `value / onChange` 传本地日期字符串，带时间时 `withTime`，限制用 `min / max` | 标签关联 id，按 Enter 不误提交，显示语言不改变传输值 |
| [TableDateTime](../../../packages/ui/src/table-date-time.tsx) | `value` 传时间戳字符串，日期与秒级时间分两行 | 无效值显示破折号，只有日期时保持单行 |
| [FileButton](../../../packages/ui/src/file-button.tsx) | `id / label / accept / onSelect`，可选 `multiple / disabled` | 文件选择归调用方，能再次选择同一文件。服务端独立验证类型和权限 |
| `LanguageSwitcher / AppearanceSwitcher` | 由应用壳统一挂载，偏好遵循[国际化](../ui-guidelines.md#控制台国际化)和根主题 | 页面不新建 Provider 或偏好键，浮层同步、输入不重置 |

`WorkbenchCard` 是应用壳的[工作台组件](../../../app/web/src/workbench-card.tsx)，限应用内使用。通用按钮、表单、表格、标签和选择器直接使用 Ant Design，页面确定布局，语义样式由共享主题控制。

## 共享样式类与表格约定

[共享样式](../../../packages/ui/src/styles.css)已提供常用骨架与内嵌容器类，优先复用，不要在业务包重复定义同名用途样式：

| 类名或约定 | 用途与注意点 |
| --- | --- |
| `.ms-page` / `.ms-toolbar` | 页面纵向骨架（`--ms-spacing`）与横向筛选栏（`--ms-toolbar-gap`）。行内筛选表单用 `<Form layout="inline" className="ms-toolbar">` 保持顶部对齐 |
| `.ms-version` | 版本或配置卡片（`--ms-inset-radius`），内部 `<details>` 与 `<pre>` 自动使用 `--ms-code-radius` |
| `.ms-resource-references` / `.ms-resource-reference` | 引用与依赖列表容器及其卡片项（`--ms-inset-radius`，分段抽屉模式下自动切为底分隔线） |
| `.ms-cell-note` / `.ms-subheading` / `.ms-section-error` | 表格单元格次要说明行（如标识、邮箱）、区块小标题、区块错误提示外边距 |
| `.ms-mono` / `.ms-tabular` | 等宽字体（`--ms-font-mono` + 自动断行，用于 ID、命令、路径）与等宽数字（金额、配额、计数） |
| `.ms-form-grid` / `.ms-full-width` / `.ms-history-entry` | 窄多列输入网格、全宽控件、时间线/操作历史条目 |
| 表格操作列 | 固定放在最后一列，设置 `fixed: "right"`、明确 `width` 并配合 `scroll={{ x }}`；操作按钮统一使用 `Button type="link"` 与 `<Space size={8} wrap>` |

## Ant Design 控件分工

| 场景 | 优先选用 | 避免 |
| --- | --- | --- |
| 对象属性与只读详情 | `Descriptions`（桌面 1–2 列，长值 `overflow-wrap: anywhere`） | 为每组只读字段手写嵌套 `Card` |
| 视图与区块切换 | 顶层同职责多视图用页头 `Segmented`（窄屏回落下拉）或 `Tabs`；辅助/诊断折叠用 `Collapse` 或 `<details>` | 同时堆叠多层 `Tabs` |
| 反馈与错误 | 持久提示与接口失败用 `Alert` + `FailureText`；短暂完成反馈用 `App.useApp().message` | 把重要失败放进会自动消失的 `message` |
| 加载与空态 | 表格用 `Table.loading`；局部区块用 `Spin`；空列表用 `Empty` 并区分「空库」与「筛选无匹配」 | 用空列表掩盖请求失败或权限拒绝 |
| 指标汇总 | 2–4 列网格（手机 2 列或单列）+ 细分隔线或 `--ms-paper` 浅底块 + `.ms-tabular` | 为每个指标套带重阴影的独立卡片 |

## 常见禁令（Don't）

以下高发错误会被 `bun run check:ui` 拦截或在评审中直接打回：

- **禁止**在业务代码写十六进制 / `rgb()` / `hsl()` 色值、Ant Design 固定色 `Tag`（如 `color="green"`）、重复 `ConfigProvider`（`check:ui` 拦截）。
- **禁止**在控制台页面、应用壳与共享 UI 写入非零像素 `border-radius` 或业务页外投 `box-shadow`（`check:ui` 拦截；1px `inset` 描边除外）。
- **禁止**在功能包直接从 `antd` 导入 `Drawer`（`check:ui` 拦截）；新建、编辑、详情、上传、授权统一使用 `WorkDrawer` 或 `SystemResourceDrawer`，不要用 `Modal` 包装工作表单。
- **禁止**在 `Form.Item` 校验规则里写静态 `message: t(...)`（`check:ui` 拦截）；必须使用 `requiredTextRules()` 或 `translatedText()`。
- **禁止**把主操作塞进筛选栏、把表格操作列留白不固定、或用无按钮语义的 `<a>`/`<div>` 模拟操作。
- **禁止**按主题扩展名写业务分支，或用 `style={{ color, background, fontFamily }}` 绕过共享主题变量。
