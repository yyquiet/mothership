import { expect, test } from "bun:test";
import { ZipFile } from "yazl";
import { PublicationError } from "@mothership/publications";
import type { SkillInspection } from "../../contracts";
import { createSkillPackages } from "../services/packages";

test("a root ZIP retains its Skill name when staging fails after an import conflict", async () => {
  const zip = new ZipFile();
  zip.addBuffer(Buffer.from("---\nname: demo\ndescription: Example\n---\nBody"), "SKILL.md");
  zip.end();
  const chunks: Buffer[] = [];
  for await (const chunk of zip.outputStream) chunks.push(Buffer.from(chunk));
  const file = new File([Buffer.concat(chunks)], "archive.zip");
  let staged: SkillInspection | undefined;
  const service = createSkillPackages({
    list: async () => [], get: async () => null,
    create: async () => { throw new PublicationError(409, "changed", "SKILL_REINSPECT"); },
    saveDraft: async () => { throw new Error("unexpected update"); },
  }, {
    start: () => crypto.randomUUID(), stageFile: () => { if (staged) throw new Error("private"); },
    savePreview: (record: SkillInspection) => { staged = record; }, loadPreview: () => staged, dropPackage: () => {},
  } as unknown as Parameters<typeof createSkillPackages>[1]);
  const actor = { userId: "admin", email: "admin@example.test", platformAdmin: true, permissions: { "skill.write": "all" } } as const;
  const inspect = () => service.inspect(actor, [file], [file.name]);
  const first = await inspect();
  expect((await service.import(actor, first.uploadId, first.packages))[0]).toMatchObject({ reinspectionRequired: true });
  const second = await inspect();
  expect(second.failures).toMatchObject([{ name: "demo", code: "SKILL_STAGING_FAILED" }]);
  expect(JSON.stringify(second)).not.toContain("private");
});
