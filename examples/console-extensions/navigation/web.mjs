/** Demonstrate navigation only. No data is read or persisted. */
export function register({ React, ui }) {
  function page(title) {
    return () => React.createElement(ui.Card, { title }, "导航示例，仅展示入口位置。");
  }
  return { pages: { overview: page("运行概览"), audit: page("审计日志"), sources: page("数据源") } };
}
