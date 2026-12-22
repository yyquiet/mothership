/** 由宿主决定各入口可见性，所有入口共用同一个前端模块。 */
export function register({ React, ui, useText }) {
  function page(title) {
    return () => React.createElement(ui.Card, { title }, "导航示例，仅展示入口位置。");
  }
  function help() {
    const text = useText();
    return React.createElement(ui.Typography, null, text("help", "在侧边栏切换工作与管理。展开分组可查看页面，点击顶栏图标可打开快捷面板。"));
  }
  return {
    pages: {
      shortcuts: help,
      team: () => "可在顶栏切换当前组织。切换后仅显示新组织允许的入口。",
      settings: () => "在「组织与访问」中管理当前组织的成员和邀请。",
      overview: page("运行概览"), audit: page("审计日志"), sources: page("数据源"),
    },
    slots: { help, profile: () => "从账号菜单添加或切换账号，也可以在设置中修改姓名和密码。" },
  };
}
