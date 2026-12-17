import { expect, test } from "bun:test";
import { checkErrorCodes, httpErrors, parameterFields, parameterReasons, sharedReasons, wireCode } from "@mothership/api/contracts";
import { agentErrorCodes } from "@mothership/agents";
import { consoleExtensionErrorCodes } from "@mothership/console-extensions";
import { schedulerErrorCodes } from "@mothership/scheduler";
import { authorizationErrorCodes } from "@mothership/authorization";
import { extensionResourceErrorCodes } from "@mothership/extension-resources";
import { identityErrorCodes } from "@mothership/identity";
import { knowledgeErrorCodes } from "@mothership/knowledge";
import { mcpErrorCodes } from "@mothership/mcp";
import { modelErrorCodes } from "@mothership/models";
import { pluginErrorCodes } from "@mothership/plugins";
import { publicationErrorCodes } from "@mothership/publications";
import { workspaceErrorCodes } from "@mothership/sandboxes";
import { skillErrorCodes } from "@mothership/skills";
import { workbenchErrorCodes } from "@mothership/workbenches";
import { updateErrorCodes } from "../workbench/cloud-update";

export const businessReasons = {
  agentErrorCodes, authorizationErrorCodes, consoleExtensionErrorCodes, schedulerErrorCodes, extensionResourceErrorCodes, identityErrorCodes,
  knowledgeErrorCodes, mcpErrorCodes, modelErrorCodes, pluginErrorCodes, publicationErrorCodes, workspaceErrorCodes, skillErrorCodes,
  workbenchErrorCodes, updateErrorCodes,
};

type Catalog = Record<string, string>;
function checkTemplates(catalog: Catalog, codes: readonly string[], params: Readonly<Record<string, readonly string[]>>) {
  for (const code of codes) {
    const text = catalog[code];
    if (typeof text !== "string" || !text.trim()) throw new Error("Missing template: " + code);
    const tokens = [...new Set(Array.from(text.matchAll(/{{(\w+)}}/g), m => m[1]))].sort();
    const expected = [...(params[code] ?? [])].sort();
    if (tokens.join() !== expected.join()) throw new Error(`Invalid parameters for ${code}: expected [${expected}], found [${tokens}]`);
  }
}

test("a missing translation in both languages and incorrect parameter names are detectable", () => {
  const params = { EXAMPLE_LIMIT: ["limit"] };
  expect(() => checkTemplates({}, ["EXAMPLE_LIMIT"], params)).toThrow("Missing template: EXAMPLE_LIMIT");
  expect(() => checkTemplates({ EXAMPLE_LIMIT: "Up to {{max}}" }, ["EXAMPLE_LIMIT"], params)).toThrow("expected [limit], found [max]");
  checkTemplates({ EXAMPLE_LIMIT: "Up to {{limit}}" }, ["EXAMPLE_LIMIT"], params);
});

test("all registered control-plane errors, including partial failures, have compatible local templates", async () => {
  checkErrorCodes(businessReasons);
  const base = [...Object.values(businessReasons).flat().map(wireCode),
    ...Object.values(httpErrors).map(([code]) => code), ...sharedReasons];
  const variants = Object.entries(parameterReasons).flatMap(([code, reasons]) => reasons.map(reason => code + "_" + reason));
  expect(new Set([...base, ...variants]).size).toBe(base.length + variants.length);
  for (const code of [...Object.keys(parameterFields), ...Object.keys(parameterReasons)]) expect(base).toContain(code);
  for (const lang of ["zh-CN", "en-US"]) {
    const url = new URL(`../../../packages/ui/src/i18n/locales/${lang}/errors.json`, import.meta.url);
    const catalog: Catalog = await Bun.file(url).json();
    checkTemplates(catalog, [...base, ...variants], parameterFields);
  }
});
