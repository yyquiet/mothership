import { initializeBuiltinResources } from "../packages/sandboxes/src/index";

const env = process.env;
await initializeBuiltinResources({
  url: new URL(env.CLUSTER_URL!), key: env.CLUSTER_KEY!, poolId: env.CLUSTER_POOL!,
  nodeId: env.NODE_ID!, nodeUrl: env.NODE_URL!, nodeKey: env.NODE_KEY!, workspaceRoot: "/workspace",
});
console.info("Cluster pool and node are ready.");
