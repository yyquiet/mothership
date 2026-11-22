import { t } from "elysia";

export const skillSchema = t.Object({
  description: t.String({ minLength: 1, maxLength: 500 }),
  instructions: t.String({ minLength: 1, maxLength: 64_000 }),
  files: t.Optional(t.Array(t.Object({
    path: t.String({ minLength: 1, maxLength: 180 }), text: t.String({ maxLength: 64_000 }),
  }), { maxItems: 25 })),
});
