# @mothership/ui

浏览器专用的共享主题、品牌和页面组件。应用根节点挂载 `ThemeProvider`，功能包使用 `PageHeader` 和 Ant Design，CSS 使用 `--ms-*` 变量。配色只在 `src/theme.ts` 定义，统一影响登录、后台、邀请、成员入口及浮层。

```tsx
import { PageHeader } from "@mothership/ui";

<section className="ms-page">
  <PageHeader title="页面名称" description="说明本页的用途。"/>
  {/* 功能内容使用 Ant Design，工具栏加 ms-toolbar。 */}
</section>
```

完整约定见[界面规范](../../docs/developer/ui-guidelines.md)。`bun run check:ui` 检查配色归属，已包含在 `bun run typecheck`；界面变更还需构建和浏览器复查。此包不包含业务逻辑、数据库或服务器路由，不导入服务端包。
