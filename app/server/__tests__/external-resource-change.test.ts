import { afterAll, expect, test } from "bun:test";
import { createSystemPublications } from "@mothership/publications";
import { openDatabase } from "../db/database";
import { enterpriseFixture } from "./enterprise-fixture";

const url = process.env.MOTHERSHIP_TEST_DATABASE_URL;
const database = url ? openDatabase(url) : undefined;
afterAll(() => database?.client.end());

test.skipIf(!database)("reserving an external metadata edit invalidates stale policy writes without changing the binding or grants", async () => {
  const { db } = database!;
  const { actor, identity } = await enterpriseFixture(db);
  const store = createSystemPublications<{ knowledgeBaseId: string }>({ db, identity, kind: "knowledge" });
  const entry = await store.create(actor, { key: crypto.randomUUID(), name: "External binding", definition: { knowledgeBaseId: "native-library" } });
  const result = await store.recordExternalChange(actor, entry.id, entry.revision);
  expect(result.revision).toBe(entry.revision + 1);
  expect(result.organizationIds).toEqual([]);
  expect(result.enabled).toBe(entry.enabled);
  expect(result.draft?.definition).toEqual({ knowledgeBaseId: "native-library" });
  await expect(store.setOrganizations(actor, entry.id, null, entry.revision)).rejects.toThrow("revision changed");
  await expect(store.recordExternalChange({ ...actor, platformAdmin: false, permissions: {} }, entry.id, result.revision)).rejects.toMatchObject({ status: 403 });
  expect((await store.history(actor, entry.id)).at(0)).toMatchObject({ operation: "sourceUpdate", details: { actorEmail: actor.email } });
});
