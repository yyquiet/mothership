import { createApp } from "./app";

const port = Number(process.env.PORT ?? "3000");
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("PORT must be between 1 and 65535");

const app = createApp().listen({ hostname: process.env.HOST ?? "127.0.0.1", port });
console.info("Mothership listening on %s", app.server?.url);
