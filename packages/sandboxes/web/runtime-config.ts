/** Browser-only configuration for the two separately authorized management APIs. */
export const runtimePages = {
  workspace: { base: "/api/workspace-resources", title: "工作台资源", purpose: "工作台", tag: "usage:workspace",
    description: "管理成员工作台的资源池、节点与实例。", lease: 2592000, maxLease: 94608000 },
  tool: { base: "/api/sandbox-resources", title: "沙盒资源", purpose: "工具沙盒", tag: "usage:tool",
    description: "管理 Agent 执行工具所用的资源池、节点与沙盒实例。", lease: 1800, maxLease: 7200 },
} as const;

/** The application fixes this kind when mounting a page; it is never a server request parameter. */
export type RuntimePageKind = keyof typeof runtimePages;
