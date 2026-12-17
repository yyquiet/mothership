import { createS3ObjectStore } from "@mothership/oss";
import { createApp } from "./app";
import { storageConfig } from "./config";
import { openDatabase } from "./db/database";
import { finishAppShutdown, shutdownHandler } from "./shutdown";
import { businessHost } from "./business-host";
import { assembleBusiness } from "./business-plugins";
import { ConfigurationError, runOperatorCommand } from "./operator-errors";

await runOperatorCommand("SERVER_START", async stage => {
  const port = Number(process.env.PORT ?? "3000");
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new ConfigurationError(
      "请将 PORT 设为 1 到 65535 之间的整数。",
      "Set PORT to an integer between 1 and 65535.",
    );
  const { DATABASE_URL, BETTER_AUTH_SECRET, MOTHERSHIP_URL } = process.env;
  if (!DATABASE_URL || !BETTER_AUTH_SECRET || !MOTHERSHIP_URL) {
    throw new ConfigurationError(
      "请设置 DATABASE_URL、BETTER_AUTH_SECRET 和 MOTHERSHIP_URL。",
      "Set DATABASE_URL, BETTER_AUTH_SECRET and MOTHERSHIP_URL.",
    );
  }
  const storage = storageConfig();
  stage("DATABASE_OPEN");
  const { db, client } = openDatabase(DATABASE_URL);
  stage("SERVER_START");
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
  const exit = shutdownHandler(stop);
  // 自动重启仅限外部监督的单实例部署。
  const restart = process.env.MOTHERSHIP_MANAGED_RESTART === "true" ? exit : undefined;
  try {
    const { workbench, webPort, resources } = await assembleBusiness(
      host,
      db,
      objectStore,
      BETTER_AUTH_SECRET,
      MOTHERSHIP_URL,
      restart,
    );
    stage("API_LISTEN");
    const app = createApp(...host.routes, ...(workbench ? [workbench.plugin] : [])).listen({
      hostname,
      port,
      maxRequestBodySize: resources.maxRequestBodySize,
    });
    tasks.push(() => app.stop());
    stage("WORKBENCH_LISTEN");
    const server = workbench?.start({ hostname, port: webPort });
    tasks.push(() => server?.stop());
    stage("SERVER_START");
    host.start();
    console.info("Mothership listening on %s", app.server?.url);
    process.once("SIGTERM", exit);
    process.once("SIGINT", exit);
  } catch (error) {
    await stop();
    throw error;
  }
});
