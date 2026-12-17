import { defineExtension } from "@mothership/console-sdk";

export default defineExtension({
  key: "acme-enterprise", name: "企业目录与报表", version: "1.0.0", host: "^2", author: "Mothership examples",
  entry: { server: "server.mjs" },
  contributes: {
    directory: true,
    knowledgePolicy: true,
    appearance: {
      name: "青屿协作",
      preset: "ocean",
      loginHeading: "登录青屿工作台"
    },
    resources: [
      {
        key: "report",
        title: "报表模板",
        protocol: 1,
        tool: "generate_report",
        description: "按已发布的模板生成文本报表",
        fields: {
          template: "模板内容（用 {period} 标记报表周期）"
        },
        inputs: {
          period: "报表周期"
        }
      }
    ]
  },
});
