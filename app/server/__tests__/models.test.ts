import { afterAll, expect, test } from "bun:test";
import { createModelsModule } from "@mothership/models";
import { createApp } from "../app";
import { openDatabase } from "../db/database";
import { enterpriseFixture } from "./enterprise-fixture";

const url = process.env.MOTHERSHIP_TEST_DATABASE_URL;
const database = url ? openDatabase(url) : undefined;
afterAll(() => database?.client.end());

test.skipIf(!database)("LiteLLM streams use mapped model names and never expose the upstream credential", async () => {
  if (!database) return;
  const { db } = database;
  const { identity, cookie, request, scope } = await enterpriseFixture(db);
  const upstream = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch(req) {
    expect(new URL(req.url).pathname).toBe("/v1/chat/completions");
    expect(req.headers.get("Authorization")).toBe("Bearer upstream-only");
    expect(await req.json()).toEqual({ model: "approved/model", user: scope.memberId, messages: [], stream: true });
    return new Response("data: {\u0022ready\u0022:true}\n\n", {
      headers: { "Content-Type": "text/event-stream", "X-Secret": "upstream-only" },
    });
  } });
  try {
    const models = createModelsModule({ db, identity,
      access: async (req) => req.headers.get("Authorization") === "Bearer workspace" ? scope : null,
      gateway: { baseURL: new URL("/v1/", upstream.url), key: "upstream-only", aliases: new Set(["approved/model"]) },
    });
    const app = createApp(identity.plugin, models.plugin);
    const path = `/api/organizations/${scope.organizationId}/models`;
    const input = { key: "chat", name: "Chat", audience: [scope.memberId], definition: { alias: "approved/model", contextWindow: 64000 } };
    expect((await request(app, path, { cookie, body: input })).status).toBe(422);
    const grant = await request(app, path + "/catalog", { cookie, body: { alias: "approved/model" } });
    expect(grant.status).toBe(200);
    const { id: grantId } = (await grant.json()).data as { id: string };
    const published = await request(app, path, { cookie, body: input });
    expect(published.status).toBe(201);
    const { versions } = (await published.json()).data as { versions: { id: string }[] };
    const endpoint = `/api/v1/runtime/models/${versions[0]!.id}/chat/completions`;
    const body = { model: "chat", messages: [], user: "forged", stream: true, api_base: "https://unapproved.example.test", extra_body: { api_key: "ignored" } };
    expect((await request(app, endpoint, { body })).status).toBe(403);
    expect((await request(app, endpoint, { bearer: "workspace", body: { ...body, model: "other" } })).status).toBe(400);
    const streamed = await request(app, endpoint, { body, bearer: "workspace" });
    expect(streamed.headers.get("Content-Type")).toBe("text/event-stream");
    expect(streamed.headers.get("X-Secret")).toBeNull();
    expect(await streamed.text()).toContain('"ready":true');
    expect((await request(app, path + "/catalog/" + grantId, { cookie, method: "DELETE" })).status).toBe(200);
    expect((await request(app, endpoint, { body, bearer: "workspace" })).status).toBe(403);
  } finally {
    await upstream.stop(true);
  }
});
