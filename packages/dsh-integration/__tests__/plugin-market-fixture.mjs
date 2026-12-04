import { existsSync } from "node:fs";

const resourceId = "10000000-0000-4000-8000-000000000001";
const versionId = "20000000-0000-4000-8000-000000000001";
const old = "20000000-0000-4000-8000-000000000002";
const item = {
  resourceId,
  versionId,
  number: 2,
  name: "工作周报助手",
  packageName: "@example/weekly",
  packageVersion: "1.1.0",
  notes: "支持按项目汇总本周进展。",
  current: true,
  publishedAt: "2026-12-01T10:00:00Z",
  withdrawnAt: null,
};
const detail = {
  ...item,
  definition: {
    format: 1,
    artifactId: "30000000-0000-4000-8000-000000000001",
    sha256: "a".repeat(64),
    packageName: item.packageName,
    packageVersion: item.packageVersion,
    size: 2000,
    dshRange: "0.2.2-rc.5",
    description: "按项目整理进展和待办，生成可分享的周报。",
    files: [],
    dependencies: [],
    bundledDependencies: [],
  },
};
const submission = {
  id: "40000000-0000-4000-8000-000000000001",
  name: "每周简报",
  packageName: "@example/brief",
  packageVersion: "1.0.0",
  submittedAt: item.publishedAt,
  notes: "新增项目周报摘要。",
  revision: 1,
  status: "pending",
  reason: null,
};
/** Controlled browser gateway for the native visual probe; responds only on the real member API paths. */
export function marketFixture(req, res) {
  const path = req.url.slice("/_mothership/plugins/".length);
  if (path === "catalog" && existsSync("/tmp/d1-probe-catalog-error")) {
    res.writeHead(503, { "Content-Type": "application/json" }).end(JSON.stringify({ error: "fixture-unavailable" }));
    return;
  }
  let data;
  if (path === "catalog") data = [detail];
  if (path === "installed") data = [];
  if (path === "catalog/" + resourceId + "/versions")
    data = [
      { ...item, reason: "allowed" },
      {
        ...item,
        versionId: old,
        number: 1,
        packageVersion: "1.0.0",
        notes: "首个发布版本。",
        current: false,
        reason: "withdrawn",
        withdrawnAt: item.publishedAt,
      },
    ];
  if (path === "catalog/" + resourceId + "/versions/" + versionId) data = detail;
  if (path === "submissions") data = [submission];
  if (path === "submissions/" + submission.id) data = submission;
  if (
    path === "submissions/" + submission.id + "/withdraw" &&
    req.method === "POST" &&
    req.headers["x-mothership-plugin-binding"] === "fixture-member-workspace"
  ) {
    submission.status = "withdrawn";
    submission.revision++;
    data = submission;
  }
  res.writeHead(data ? 200 : 404, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
    "x-mothership-plugin-binding": "fixture-member-workspace",
  });
  res.end(JSON.stringify(data ?? { error: "unavailable" }));
}
