import { openapi } from "@elysiajs/openapi";
import { Elysia, t, type AnyElysia } from "elysia";
import { IdentityError } from "@mothership/identity";
import { version as releaseVersion } from "../../package.json";

/** Creates the HTTP application without opening a socket. */
export function createApp(...plugins: AnyElysia[]) {
  const version = process.env.MOTHERSHIP_VERSION?.trim() || releaseVersion;
  const gitRevision = process.env.MOTHERSHIP_GIT_REVISION?.trim() || null;
  return new Elysia()
    .onError(({ error, status }) => {
      if (error instanceof IdentityError) return status(error.status, { error: error.message, ...(error.code ? { code: error.code } : {}) });
    })
    .use(openapi({ documentation: { info: { title: "Mothership", version } } }))
    .use(plugins)
    .get("/health", ({ set }) => {
      set.headers["Cache-Control"] = "no-store";
      return { status: "ok" as const, version, gitRevision };
    }, {
      response: t.Object({ status: t.Literal("ok"), version: t.String(), gitRevision: t.Nullable(t.String()) }),
      detail: { summary: "Health probe" },
    });
}
