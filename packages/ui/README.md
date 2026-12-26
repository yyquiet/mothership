# @mothership/ui

共享主题、品牌和浏览器页面组件。应用根节点挂载 `ThemeProvider`，功能包使用 `PageHeader` 和 Ant Design，CSS 使用 `--ms-*` 变量。配色只在 `src/theme.ts` 定义，统一影响登录、后台、邀请、成员入口及浮层。

纯数据入口 `@mothership/ui/brand` 可供服务端和 DSH 适配器使用。parseBrand 只接受[部署级品牌](../../docs/developer/ui-guidelines.md)的公开字段。控制台组件使用 useBrand，保留用户配色模式。品牌扩展不注入 CSS 或脚本。

```tsx
import { PageHeader } from "@mothership/ui";

<section className="ms-page">
  <PageHeader title="页面名称" description="说明本页的用途。"/>
  {/* 功能内容使用 Ant Design，工具栏加 ms-toolbar。 */}
</section>
```

开发控制台界面先读[设计系统入口](../../docs/developer/design-system/README.md)，产品级交互见[界面规范](../../docs/developer/ui-guidelines.md)。`bun run check:ui` 检查配色归属、圆角几何与界面约定，已包含在 `bun run typecheck`；界面变更还需构建和浏览器复查。此包不包含业务逻辑、数据库或服务器路由，不导入服务端包。
