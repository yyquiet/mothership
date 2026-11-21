import { createWorkbench } from "./workbench/gateway";
import { createCluster, createSandboxesModule } from "@mothership/sandboxes";
import { sandboxConfig } from "./config";
import { createIdentityModule } from "@mothership/identity";
import { createApp } from "./app";
import { openDatabase } from "./db/database";

const port = Number(process.env.PORT ?? "3000");
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("PORT must be between 1 and 65535");
const { DATABASE_URL, BETTER_AUTH_SECRET, MOTHERSHIP_URL } = process.env;
if (!DATABASE_URL || !BETTER_AUTH_SECRET || !MOTHERSHIP_URL) {
  throw new Error("DATABASE_URL, BETTER_AUTH_SECRET, and MOTHERSHIP_URL are required");
}
const { db, client } = openDatabase(DATABASE_URL);
const identity = createIdentityModule({ db, secret: BETTER_AUTH_SECRET, baseURL: MOTHERSHIP_URL });
const settings = sandboxConfig();
const sandboxes = settings ? createSandboxesModule({ db, identity, ...settings, cluster: createCluster({ ...settings, relaySecret: BETTER_AUTH_SECRET }) }) : null;
const domain = process.env.WORKBENCH_DOMAIN;
const webPort = Number(process.env.WORKBENCH_PORT ?? "3001");
if (domain && !/^[a-z0-9]+(?:[.\-][a-z0-9]+)*$/i.test(domain)) throw new Error("Invalid WORKBENCH_DOMAIN");
const workbench = domain && sandboxes && settings ? createWorkbench({
  identity, workspaces: sandboxes.service, cluster: settings, domain,
  port: Number(process.env.WORKBENCH_PUBLIC_PORT ?? 0), secure: process.env.WORKBENCH_HTTP !== "true",
  relaySecret: BETTER_AUTH_SECRET,
}) : null;
const app = createApp(identity.plugin, ...(sandboxes ? [sandboxes.plugin] : []),
  ...(workbench ? [workbench.plugin] : [])).listen({ hostname: process.env.HOST ?? "127.0.0.1", port });
console.info("Mothership listening on %s", app.server?.url);
const workbenchServer = workbench?.start({ hostname: process.env.HOST ?? "127.0.0.1", port: webPort });
const stop = async () => { await Promise.all([app.stop(), workbenchServer?.stop()]); await client.end(); };
process.once("SIGTERM", stop);
process.once("SIGINT", stop);
