# Minimal

这是可独立打包的静态控制台主题。将 `extension.ts` 和 `theme.ts` 一起复制到插件仓库，修改 `key`、`name` 和版本即可开始。`theme.ts` 导出 `standard`，包含明暗色板、字体和尺寸。没有 SDK 依赖、可执行入口、图片或登录与工作台覆盖。

按[主题扩展规范](../../../docs/developer/theme-extension.md)选择视觉参数、资产和目标端。在已安装依赖的 Mothership 主仓根目录运行以下命令。浏览器检查需要 agent-browser 和 Chrome。

Copy both TypeScript files to your plugin repository and change the key, name and version. No SDK import is required. From the Mothership root, set `src` to the copied directory or use the example below. The browser test uses in-memory data and leaves installed themes unchanged.

```sh
src=examples/console-extensions/minimal-theme
out=$(mktemp -d)
bun run extension:pack "$src" "$out/theme.zip"
bun run --cwd app build:web
STANDARD_THEME_ZIP="$out/theme.zip" bun app/web/src/__tests__/appearance.browser.mjs
```
