import { openapi } from "@elysiajs/openapi";
import { Elysia, t, type AnyElysia } from "elysia";
import { IdentityError } from "@mothership/identity";

/** Creates the HTTP application without opening a socket. */
export function createApp(...plugins: AnyElysia[]) {
  return new Elysia()
    .onError(({ error, status }) => {
      if (error instanceof IdentityError) return status(error.status, { error: error.message, ...(error.code ? { code: error.code } : {}) });
    })
    .use(openapi({ documentation: { info: { title: "Mothership", version: "0.1.0" } } }))
    .use(plugins)
    .get("/health", () => ({ status: "ok" as const }), {
      response: t.Object({ status: t.Literal("ok") }),
      detail: { summary: "Health probe" },
    });
}
