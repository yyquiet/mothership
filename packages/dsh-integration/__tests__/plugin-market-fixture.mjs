import { existsSync, readFileSync, writeFileSync } from "node:fs";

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
    bundledDependencies: [{ name: "weekly-render", version: "2.4.1", sha256: "b".repeat(64), license: "MIT" }],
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
  const path = req.url.slice("/api/v1/workbench/plugins/".length);
  const requestId = crypto.randomUUID();
  const failure = { requestId, error: { code: "UNAVAILABLE", message: "fixture-unavailable" } };
  res.setHeader("X-Request-Id", requestId);
  if (path === "catalog" && existsSync("/tmp/d1-probe-catalog-error")) {
    res.writeHead(503, { "Content-Type": "application/json" }).end(JSON.stringify(failure));
    return;
  }
  const scenarioPath = "/tmp/d1-probe-scenario.json";
  const scenario = existsSync(scenarioPath) ? JSON.parse(readFileSync(scenarioPath, "utf8")) : {};
  const other = {
    ...detail,
    resourceId: "10000000-0000-4000-8000-000000000002",
    versionId: "20000000-0000-4000-8000-000000000003",
    name: "会议记录",
    packageName: "@example/notes",
    definition: { ...detail.definition, packageName: "@example/notes" },
  };
  const report = {
    source: "workspace-report",
    instanceId: "30000000-0000-4000-8000-000000000001",
    observedAt: new Date().toISOString(),
    fresh: true,
    resourceId,
    versionId: scenario.unknownVersion ? "20000000-0000-4000-8000-000000000004" : old,
    observed: scenario.observed ?? "running",
    policy: scenario.policy ?? "allowed",
    userEnabled: true,
    nativeEnabled: scenario.nativeEnabled ?? (scenario.observed !== "disabled"),
    running: scenario.observed !== "disabled",
    runningVia: scenario.runningVia ?? [],
  };
  let data, status;
  if (path === "__probe/ledger") {
    if (scenario.ledger === "personal") data = null;
    else if (typeof scenario.ledger === "number") status = scenario.ledger;
    else data = report;
  }
  if (path === "__probe/dispatch" && req.method === "POST") {
    writeFileSync("/tmp/d1-probe-host-called", "yes");
    status = 503;
  }
  if (path === "catalog") data = scenario.twoEntries ? [detail, other] : [detail];
  if (path === "installed") data = scenario.installed ? [report] : [];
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
  if (path === "catalog/" + resourceId + "/versions/" + versionId) {
    status = scenario.exactStatus;
    if (!status) data = detail;
  }
  if (path === "author-targets") data = [];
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
  res.writeHead(status ?? (data === undefined ? 404 : 200), {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
    "x-mothership-plugin-binding": "fixture-member-workspace",
  });
  res.end(JSON.stringify(data === undefined ? failure : { data, requestId }));
}
