import { initializeBuiltinResources, WorkspaceError } from "../packages/sandboxes/src/index";

// The initializer image bundles this entry independently of the control server.
const env = process.env;
const english = /^en(?:$|[-_.@])/i.test(env.LC_ALL || env.LC_MESSAGES || env.LANG || "en");
const url = URL.parse(env.CLUSTER_URL ?? "");

async function initialize(tool: boolean) {
  const poolId = tool ? env.TOOL_CLUSTER_POOL ?? "tool-default" : env.CLUSTER_POOL;
  const nodeId = tool ? env.TOOL_NODE_ID ?? "tool-local-node" : env.NODE_ID;
  const nodeUrl = tool ? env.TOOL_NODE_URL : env.NODE_URL;
  const nodeKey = tool ? env.TOOL_NODE_KEY : env.NODE_KEY;
  const report = (zh: string, en: string) => {
    console.error(tool ? "[TOOL_CLUSTER_INIT]" : "[WORKSPACE_CLUSTER_INIT]", english ? en : zh);
    process.exitCode = 1;
  };
  if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password || !env.CLUSTER_KEY) {
    return report("请设置不含凭据的 HTTP(S) CLUSTER_URL 和独立的 CLUSTER_KEY。",
      "Set CLUSTER_URL to an HTTP(S) URL without credentials and supply CLUSTER_KEY separately.");
  }
  if (!poolId || !nodeId || !nodeUrl || !nodeKey) {
    return tool
      ? report("请检查 TOOL_CLUSTER_POOL、TOOL_NODE_ID、TOOL_NODE_URL 和 TOOL_NODE_KEY。", "Check TOOL_CLUSTER_POOL, TOOL_NODE_ID, TOOL_NODE_URL and TOOL_NODE_KEY.")
      : report("请检查 CLUSTER_POOL、NODE_ID、NODE_URL 和 NODE_KEY。", "Check CLUSTER_POOL, NODE_ID, NODE_URL and NODE_KEY.");
  }
  try {
    await initializeBuiltinResources({
      url, key: env.CLUSTER_KEY, kind: tool ? "tool" : "workspace", poolId, nodeId, nodeUrl, nodeKey, workspaceRoot: "/workspace",
    });
    console.info(tool ? "Tool sandbox pool and node are ready." : "Cluster pool and node are ready.");
    return true;
  } catch (error) {
    if (error instanceof WorkspaceError) {
      if (error.status === 409) return report("请核对已登记的节点地址、资源池和节点用途。", "Check registered node addresses and the purpose of the pool and node.");
      if (error.status === 400) return report("请更正节点连接地址。", "Correct the node connection URL.");
      if (error.status === 502) return report("请核对 Cluster 版本与接口兼容性。", "Check Cluster version and API compatibility.");
    }
    report("初始化失败。请检查 Cluster 连通性、访问密钥和节点健康状态。", "Initialization failed. Check Cluster connectivity, access keys and node health.");
  }
}

if (await initialize(false)) await initialize(true);
