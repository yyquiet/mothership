import { openapi } from "@elysiajs/openapi";
import { Elysia, t, type AnyElysia } from "elysia";

/** Creates the HTTP application without opening a socket. */
export function createApp(...plugins: AnyElysia[]) {
  return new Elysia()
    .use(openapi({ documentation: { info: { title: "Mothership", version: "0.1.0" } } }))
    .use(plugins)
    .get("/health", () => ({ status: "ok" as const }), {
      response: t.Object({ status: t.Literal("ok") }),
      detail: { summary: "Health probe" },
    });
}
