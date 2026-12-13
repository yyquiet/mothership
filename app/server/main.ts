import { createS3ObjectStore } from "@mothership/oss";
import { createApp } from "./app";
import { storageConfig } from "./config";
import { openDatabase } from "./db/database";
import { finishAppShutdown } from "./shutdown";
import { businessHost } from "./business-host";
import { assembleBusiness } from "./business-plugins";

const port = Number(process.env.PORT ?? "3000");
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("PORT must be between 1 and 65535");
const { DATABASE_URL, BETTER_AUTH_SECRET, MOTHERSHIP_URL } = process.env;
if (!DATABASE_URL || !BETTER_AUTH_SECRET || !MOTHERSHIP_URL) {
  throw new Error("DATABASE_URL, BETTER_AUTH_SECRET, and MOTHERSHIP_URL are required");
}
const storage = storageConfig();
const { db, client } = openDatabase(DATABASE_URL);
const host = businessHost();
const objectStore = storage ? createS3ObjectStore(storage) : null;
const hostname = process.env.HOST ?? "127.0.0.1";
const tasks: (() => void | Promise<unknown>)[] = [host.close];
let shutdown: Promise<void> | undefined;
const stop = () =>
  (shutdown ??= finishAppShutdown(
    tasks,
    () => objectStore?.close(),
    () => client.end(),
  ));
// Enabled only for a supervised single-instance deployment. The browser never controls a shell.
const restart =
  process.env.MOTHERSHIP_MANAGED_RESTART === "true"
    ? () => {
        const timeout = setTimeout(() => process.exit(1), 30000);
        void stop().then(
          () => {
            clearTimeout(timeout);
            process.exit(0);
          },
          () => process.exit(1),
        );
      }
    : undefined;
try {
  const { workbench, webPort, resources } = await assembleBusiness(
    host,
    db,
    objectStore,
    BETTER_AUTH_SECRET,
    MOTHERSHIP_URL,
    restart,
  );
  const app = createApp(...host.routes, ...(workbench ? [workbench.plugin] : [])).listen({
    hostname,
    port,
    maxRequestBodySize: resources.maxRequestBodySize,
  });
  tasks.push(() => app.stop());
  const server = workbench?.start({ hostname, port: webPort });
  tasks.push(() => server?.stop());
  host.start();
  console.info("Mothership listening on %s", app.server?.url);
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
} catch (error) {
  await stop();
  throw error;
}
