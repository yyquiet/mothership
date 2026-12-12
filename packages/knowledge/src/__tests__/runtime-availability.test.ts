import { expect, test } from "bun:test";
import { createKnowledgeModule, type KnowledgeDependencies } from "../index";

test("unconfigured knowledge starts without touching the engine, denies ordinary management, and reports no native SSO", async () => {
  let admin = true;
  const module = createKnowledgeModule({ db: {}, config: null, access: async () => null,
    identity: { actor: async () => ({ userId: "user", email: "user@example.test", platformAdmin: admin, permissions: admin ? { "knowledge.read": "all" } : {} }), activeMember: async () => true } } as unknown as KnowledgeDependencies);
  const get = () => module.plugin.handle(new Request("https://platform.example/api/knowledge/service"));
  expect(await (await get()).json()).toMatchObject({ configured: false, state: "unconfigured", sso: "disabled" });
  admin = false; expect((await get()).status).toBe(403);
  await module.close();
});
