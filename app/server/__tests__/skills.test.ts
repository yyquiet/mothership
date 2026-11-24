import { afterAll, expect, test } from "bun:test";
import { createSkillsModule, validateSkill } from "@mothership/skills";
import { createApp } from "../app";
import { openDatabase } from "../db/database";
import { enterpriseFixture } from "./enterprise-fixture";

const dbUrl = process.env.MOTHERSHIP_TEST_DATABASE_URL;
const database = dbUrl ? openDatabase(dbUrl) : undefined;
afterAll(() => database?.client.end());

test("Skill references cannot escape their bundle or replace its entrypoint", () => {
  const definition = { description: "Reference", instructions: "Read references/guide.md" };
  for (const path of ["../escape.md", "/tmp/file.txt", "references/../file.md", "references/run.sh", "skill.md", "references\\readme.md"]) {
    expect(() => validateSkill({ ...definition, files: [{ path, text: "" }] }, "company-guide")).toThrow();
  }
  expect(() => validateSkill({ ...definition, files: [{ path: "Guide.md", text: "" }, { path: "guide.md", text: "" }] }, "company-guide")).toThrow();
});

test.skipIf(!database)("published Skill keeps old reference contents pinned to the version ID", async () => {
  if (!database) return;
  const { db } = database;
  const { identity, scope, cookie, request } = await enterpriseFixture(db);
  const skills = createSkillsModule({ db, identity });
  const app = createApp(identity.plugin, skills.plugin);
  const route = `/api/organizations/${scope.organizationId}/skills`;
  const name = "Company Guide";
  const definition = { description: "Reference", instructions: "Read references/guide.md", files: [{ path: "references/guide.md", text: "one" }] };
  const response = await request(app, route, { cookie, body: { key: "company-guide", name, audience: null, definition } });
  expect(response.status).toBe(200);
  const { id, versions } = await response.json() as { id: string; versions: { id: string }[] };
  expect((await request(app, route + "/" + id + "/versions", { cookie, body: {
    name, definition: { ...definition, files: [{ path: "references/guide.md", text: "two" }] },
  } })).status).toBe(200);
  expect((await skills.current(scope))[0]?.version.definition.files?.[0]?.text).toBe("two");
  expect((await skills.visible(scope, versions[0]!.id))?.version.definition.files?.[0]?.text).toBe("one");
});
