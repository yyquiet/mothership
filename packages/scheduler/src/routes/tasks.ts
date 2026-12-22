import { Elysia } from "elysia";
import { z } from "zod";
import { can, type Permissions } from "@mothership/authorization";
import { statuses } from "../../contracts";
import type { Registry } from "../services/registry";
import { invalidTimeout, SchedulerError } from "../services/errors";

const revision = z.int().positive();
const settings = z.strictObject({ revision, enabled: z.boolean().nullable(), cron: z.string().trim().max(128).nullable(),
  timeoutSeconds: z.int().min(1).max(3600).nullable() });
const history = z.strictObject({ source: z.enum(["builtin", "extension"]).optional(), ownerId: z.string().min(1).max(128).optional(),
  taskId: z.uuid().optional(), status: z.enum(statuses).optional(), page: z.coerce.number().int().min(1).max(10000000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20) });
function parse<T>(schema: z.ZodType<T>, input: unknown) {
  const result = schema.safeParse(input);
  if (!result.success) {
    if (result.error.issues.every(issue => issue.path[0] === "timeoutSeconds")) throw invalidTimeout();
    throw new SchedulerError(422, "调度参数无效，请检查任务、周期与执行时限", "SCHEDULER_INVALID_INPUT");
  }
  return result.data;
}
export interface Access {
  identity: { actor(headers: Headers): Promise<{ userId: string; permissions?: Permissions } | null> };
  origin: string;
  enabled: boolean;
}
/** 读、修改计划和执行分别鉴权。任务不继承触发者权限。 */
export function taskRoutes({ identity, origin, enabled }: Access, service: Registry) {
  async function actor(request: Request, action?: "scheduler.manage" | "scheduler.run") {
    const user = await identity.actor(request.headers);
    if (!user) throw new SchedulerError(401, "请先登录", "UNAUTHENTICATED");
    if (!can(user, "scheduler.read") || (action && !can(user, action)))
      throw new SchedulerError(403, "Scheduler permission denied", "PERMISSION_DENIED");
    if (action && request.headers.get("origin") !== origin)
      throw new SchedulerError(403, "Invalid request origin", "INVALID_ORIGIN");
    return user.userId;
  }
  const plugin = new Elysia({ name: "scheduler" })
    .onBeforeHandle(({ set }) => { set.headers["Cache-Control"] = "no-store"; })
    .onError(({ error, status }) => {
      if (error instanceof SchedulerError) return status(error.status, { error: error.message, code: error.code });
    })
    .get("/api/scheduler/status", async ({ request }) => {
      await actor(request);
      return { enabled };
    });
  if (!enabled) return plugin;
  return plugin
    .get("/api/scheduler/tasks", async ({ request }) => {
      await actor(request);
      return service.overview();
    })
    .get("/api/scheduler/runs", async ({ request, query }) => {
      await actor(request);
      return service.history(parse(history, query));
    })
    .put("/api/scheduler/tasks/:id", async ({ request, params, body }) => {
      const user = await actor(request, "scheduler.manage");
      const { revision, ...changes } = parse(settings, body);
      return service.save(parse(z.uuid(), params.id), revision, changes, user);
    })
    .post("/api/scheduler/tasks/:id/run", async ({ request, params, body }) => {
      const user = await actor(request, "scheduler.run");
      return service.manual(parse(z.uuid(), params.id), parse(z.strictObject({ revision }), body).revision, user, request.signal);
    })
    .post("/api/scheduler/tasks/:id/stop", async ({ request, params, body }) => {
      await actor(request, "scheduler.run");
      service.stop(parse(z.uuid(), params.id), parse(z.strictObject({ runId: z.uuid() }), body).runId);
      return { stopping: true };
    });
}
