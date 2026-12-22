import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { schedules } from "./repositories/schedules";
import { taskRoutes, type Access } from "./routes/tasks";
import { registry } from "./services/registry";
export { schedulerErrorCodes, SchedulerError } from "./services/errors";
export type { Execution, Provider } from "./services/executor";

/** 由宿主在所有来源激活后启动，在处置任一处理器之前关闭。 */
export function createScheduler(deps: Access & { db: PostgresJsDatabase }) {
  const repo = schedules(deps.db);
  const service = registry(repo);
  return { plugin: taskRoutes(deps, service), start: service.start, tick: service.tick, close: service.close,
    extensionEnabled: service.extensionEnabled, clean: () => repo.clean(Date.now()) };
}
