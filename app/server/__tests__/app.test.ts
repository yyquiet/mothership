import { expect, test } from "bun:test";
import { createApp } from "../app";

test("responds to the health probe and documents it", async () => {
  const app = createApp();
  const health = await app.handle(new Request("http://localhost/health"));
  expect(health.status).toBe(200);
  expect(await health.json()).toEqual({ status: "ok" });
  const schema = await app.handle(new Request("http://localhost/openapi/json"));
  expect(schema.status).toBe(200);
  expect(await schema.json()).toHaveProperty("paths./health.get");
});
