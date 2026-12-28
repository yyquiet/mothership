import { expect, test } from "bun:test";
import type { BrowserApi } from "@mothership/ui";
import type { ResourceType } from "../../contracts";
import { contentRows, current, path, resourceApi, type Entry } from "../resource";

const type: ResourceType = {
  type: "acme.report", key: "report", title: "报表", description: "报表模板", installationId: crypto.randomUUID(),
  generation: "current-generation", protocol: 1, fields: { marker: "内容" }, inputs: {}, tool: "report",
};

test("shared drawers use the opened type and generation without scoping unrelated requests", async () => {
  const calls: string[] = [];
  const api = resourceApi((async (url: string) => { calls.push(url); }) as BrowserApi, type);
  const query = "?type=acme.report&installationId=" + type.installationId + "&generation=current-generation";
  await api(path);
  await api(path + "/id/organizations", "PATCH", { revision: 1 });
  await api(path + "/id/history");
  await api("/api/grant-subjects");
  expect(calls).toEqual([path + query, path + "/id/organizations" + query, path + "/id/history" + query, "/api/grant-subjects"]);
});

test("the draft compares with the selected release even when withdrawn, including removed and newly declared fields", () => {
  const release = {
    id: "v2", number: 2, resourceId: "id", name: "月报", notes: null, publishedAt: "2026-01-01", withdrawnAt: "2026-02-01",
    definition: { ...type, values: { marker: "旧" }, available: false },
  };
  const entry: Entry = {
    id: "id", name: release.name, key: "monthly", enabled: true, kind: "extensionResource", organizationIds: [], revision: 5,
    currentVersionId: release.id, updatedAt: "2026-02-01", versions: [release, { ...release, id: "v1", number: 1, withdrawnAt: null }],
    draft: { revision: 4, name: "季报", definition: { ...type, inputs: { day: "日期" }, fields: { body: "正文" }, values: { body: "新" } } },
  };
  expect(current(entry)).toBe(release);
  const changes = contentRows(entry).filter(row => row.published !== row.draft);
  expect(changes.map(row => [row.label, row.published, row.draft])).toEqual([
    ["名称", "月报", "季报"], ["调用参数", "", "day"], ["内容", "旧", undefined], ["正文", undefined, "新"],
  ]);
});
