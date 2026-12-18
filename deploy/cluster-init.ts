import { initializeBuiltinResources, WorkspaceError } from "../packages/sandboxes/src/index";

// The initializer image bundles this entry independently of the control server.
const env = process.env;
const url = URL.parse(env.CLUSTER_URL ?? "");

async function initialize(tool: boolean) {
  const poolId = tool ? env.TOOL_CLUSTER_POOL ?? "tool-default" : env.CLUSTER_POOL;
  const nodeId = tool ? env.TOOL_NODE_ID ?? "tool-local-node" : env.NODE_ID;
  const nodeUrl = tool ? env.TOOL_NODE_URL : env.NODE_URL;
  const nodeKey = tool ? env.TOOL_NODE_KEY : env.NODE_KEY;
  const report = (reason: string, message: string) => {
    console.error(`[${tool ? "TOOL" : "WORKSPACE"}_CLUSTER_${reason}]`, message);
    process.exitCode = 1;
  };
  if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password || !env.CLUSTER_KEY) {
    return report("CONFIG_INVALID",
      "Set CLUSTER_URL to an HTTP(S) URL without credentials and supply CLUSTER_KEY separately.");
  }
  if (!poolId || !nodeId || !nodeUrl || !nodeKey) {
    return tool
      ? report("NODE_CONFIG_INVALID", "Check TOOL_CLUSTER_POOL, TOOL_NODE_ID, TOOL_NODE_URL and TOOL_NODE_KEY.")
      : report("NODE_CONFIG_INVALID", "Check CLUSTER_POOL, NODE_ID, NODE_URL and NODE_KEY.");
  }
  try {
    await initializeBuiltinResources({
      url, key: env.CLUSTER_KEY, kind: tool ? "tool" : "workspace", poolId, nodeId, nodeUrl, nodeKey, workspaceRoot: "/workspace",
    });
    console.info(tool ? "Tool sandbox pool and node are ready." : "Cluster pool and node are ready.");
    return true;
  } catch (error) {
    if (error instanceof WorkspaceError) {
      if (error.status === 409) return report("REGISTRATION_CONFLICT", "Check registered node addresses and the purpose of the pool and node.");
      if (error.status === 400) return report("NODE_URL_INVALID", "Correct the node connection URL.");
      if (error.status === 502) return report("API_INCOMPATIBLE", "Check Cluster version and API compatibility.");
    }
    report("INIT_FAILED", "Initialization failed. Check Cluster connectivity, access keys and node health.");
  }
}

if (await initialize(false)) await initialize(true);
