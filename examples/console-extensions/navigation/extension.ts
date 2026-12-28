import { defineExtension } from "@mothership/console-sdk";

export default defineExtension({
  key: "acme-observability", name: "导航示例", version: "1.1.2", author: "Mothership examples",
  entry: { web: "web.mjs" },
  description: "在工作区、管理区和账号菜单增加入口。",
  changelog: "按当前 SDK 重新构建，保存个人和团队配置后立即生效。",
  config: {
    shortcut: { type: "string", title: "快捷操作名称", scope: "user" },
    team: { type: "boolean", title: "显示团队提示", scope: "organization", default: true },
  },
  locales: {
    "en-US": {
      name: "Navigation example", description: "Adds workspace, administration and account menu entries.",
      "groups.tools": "Tools", "pages.shortcuts": "Shortcuts", "slots.help": "Navigation help",
      changelog: "Rebuilt for the current SDK. Personal and team settings take effect on save.",
      "groups.observability": "Observability", "pages.team": "Team", "pages.settings": "Team settings",
      "pages.overview": "Overview", "pages.audit": "Audit log", "pages.sources": "Data sources", "slots.profile": "Account help",
      "config.shortcut": "Shortcut name", "config.team": "Show team hints",
      help: "Switch between work and administration from the sidebar. Open a group to see its pages.",
    },
  },
  contributes: {
    groups: [
      {
        key: "tools",
        title: "常用工具",
        icon: "AppstoreOutlined",
        order: 30
      },
      {
        key: "observability",
        title: "可观测性",
        icon: "LineChartOutlined",
        order: 300
      }
    ],
    pages: [
      {
        key: "shortcuts",
        title: "快捷操作",
        area: "work",
        access: "authenticated",
        group: "tools",
        icon: "ReadOutlined"
      },
      {
        key: "team",
        title: "团队入口",
        area: "work",
        access: "organization",
        order: 40
      },
      {
        key: "settings",
        title: "团队设置说明",
        area: "manage",
        access: "organizationAdmin",
        group: "organization"
      },
      {
        key: "overview",
        title: "运行概览",
        group: "observability",
        order: 10
      },
      {
        key: "audit",
        title: "审计日志",
        group: null,
        order: 350
      },
      {
        key: "sources",
        title: "数据源",
        group: "resources"
      }
    ],
    slots: [
      {
        key: "help",
        title: "导航帮助",
        at: "header.actions",
        access: "authenticated",
        icon: "ReadOutlined"
      },
      {
        key: "profile",
        title: "账号帮助",
        at: "account.menu",
        access: "authenticated",
        icon: "UserOutlined"
      }
    ]
  },
});
