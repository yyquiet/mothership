import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import type { PluginApprovalInput, PluginDefinition, PluginRejectionInput, PluginSubmission } from "@mothership/plugins/contracts";
import type { SystemPublicationEvent, SystemResourceEntry, SystemVersion } from "@mothership/publications/contracts";
import type { SkillDefinition, SkillManifest } from "@mothership/skills/contracts";

type Entry = SystemResourceEntry<PluginDefinition>;
type Version = SystemVersion<PluginDefinition>;
type DetailRead = "ready" | "slow" | "fail";
const scenarios = ["update", "reject-failure", "publish-failure", "conflict", "first", "member", "org-admin", "management", "action-failure"] as const;
type Scenario = typeof scenarios[number];
const id = () => crypto.randomUUID();
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const at = "2026-12-04T08:24:16.000Z";
const admin = { userId: id(), email: "admin@preview.invalid", name: "平台管理员", platformAdmin: true };
const author = { id: id(), email: "author@preview.invalid", name: "林可", platformAdmin: false, active: true,
  canSuspend: true, createdAt: at, updatedAt: at, organizations: [] };
const team = { id: id(), name: "产品研发部", active: true };
const support = { id: id(), name: "客户支持部", active: true };
const pendingId = id(), resourceId = id(), workspaceId = id();
const skillId = id();
const skillVersionId = id();
const name = "工作周报助手", packageName = "@team/weekly-helper";
const markdown = "# 工作周报\n\n按照进展、问题和计划整理。\n\n<script>document.body.dataset.executed = 'bad'</script>\n\n[不可信链接](javascript:alert(1))";
const oldContents = { "package.json": JSON.stringify({ name: packageName, version: "1.0.0" }, null, 2),
  "dist/host.mjs": "export default {}\n", "dist/client.js": "// 仅预览周报\n", "old.txt": "旧入口\n", "assets/data.bin": "\u0000old" };

/** Generates fixture metadata from the same bytes returned by the file API. */
function definition(contents: Record<string, string>, packageVersion: string): PluginDefinition {
  const files = Object.entries(contents).map(([path, text]) => ({ path, size: Buffer.byteLength(text), sha256: sha(text) }));
  const packed = JSON.stringify(contents);
  return { format: 1, artifactId: id(), packageName, packageVersion, sha256: sha(packed), size: Buffer.byteLength(packed),
    description: "把本周进展整理为可分享的周报。", dshRange: ">=0.2.2-rc.5 <0.3.0", files,
    bundledDependencies: [{ name: "weekly-format", version: "0.4.0", sha256: sha("weekly-format"), license: "MIT" }],
    dependencies: [{ kind: "skill", resourceId: id(), versionId: id() }] };
}

function seed(scenario: Scenario) {
  const first = scenario === "first";
  const packageVersion = first ? "1.0.0" : "1.1.0";
  const contents = { "package.json": JSON.stringify({ name: packageName, version: packageVersion }, null, 2),
    "dist/host.mjs": "export default {}\n", "dist/client.js": "// 增加 Markdown 导出和标题换行\n", "resources/weekly/SKILL.md": markdown,
    "assets/data.bin": "\u0000new" };
  const old: Version = { id: id(), resourceId, number: 1, name, definition: definition(oldContents, "1.0.0"),
    notes: "提供周报预览。", publishedAt: "2026-12-03T03:04:05.000Z", withdrawnAt: null };
  const candidate = definition(contents, packageVersion);
  const submission: PluginSubmission = { id: pendingId, resourceId: first ? null : resourceId, artifactId: candidate.artifactId,
    name, packageName, packageVersion, notes: "新增 Markdown 导出，长标题自动换行。",
    definition: candidate, authorId: author.id, source: { kind: "managed-dsh", organizationId: team.id, workspaceId },
    submittedAt: at, revision: 1, status: "pending", reason: null, publishedVersionId: null };
  const entry: Entry | null = first ? null : { id: resourceId, kind: "plugin", key: id(), name, enabled: true, organizationIds: [team.id],
    revision: 6, currentVersionId: old.id, updatedAt: old.publishedAt, draft: null, versions: [old] };
  const previous = first ? [] : [{ ...submission, id: id(), artifactId: old.definition.artifactId, packageVersion: old.definition.packageVersion,
    notes: old.notes!, definition: old.definition, submittedAt: old.publishedAt, status: "published" as const, publishedVersionId: old.id }];
  if (entry && (scenario === "management" || scenario === "action-failure")) {
    const current: Version = { id: id(), resourceId, number: 2, name, definition: candidate, notes: submission.notes, publishedAt: at, withdrawnAt: null };
    entry.organizationIds = null;
    entry.currentVersionId = current.id;
    entry.versions.unshift(current);
    previous.push({ ...submission, id: id(), status: "published", publishedVersionId: current.id });
  }
  const skill: SystemResourceEntry<SkillManifest, SkillDefinition> = { id: skillId, kind: "skill", key: "weekly-summary", name: "周报整理 Skill",
    revision: 6, enabled: true, organizationIds: null, currentVersionId: skillVersionId, updatedAt: at, draft: null,
    versions: [{ id: skillVersionId, resourceId: skillId, number: 1, name: "周报整理 Skill", publishedAt: at, withdrawnAt: null, notes: null,
      definition: { description: "按周整理团队进展。", instructions: "按模块总结本周进展。" } }] };
  return { entry, submission, previous, contents, skill, injected: false, detailRead: "ready" as DetailRead, history: [] as SystemPublicationEvent[],
    receipts: new Map<string, { body: unknown; reply: Version | PluginSubmission }>(),
    requests: [] as { method: string; path: string; account?: string; status?: number; body?: unknown; detailRead?: DetailRead; resourceRevision?: number }[] };
}
let scenario: Scenario = "update";
let state = seed(scenario);
function reply(body: object, status: number) {
  const requestId = id();
  return Response.json({ ...body, requestId }, { status, headers: { "Cache-Control": "no-store", "X-Request-Id": requestId } });
}
const json = (data: unknown) => reply({ data }, 200);
const failure = (status: number, code: string, message = "请求失败") =>
  reply({ error: { code: code.toUpperCase().replaceAll("-", "_"), message } }, status);

/** Commits one fixture publication, either for this reviewer or for the concurrent-admin scenario. */
function publish({ entry, submission }: typeof state) {
  const version: Version = { id: id(), resourceId, name, number: (entry?.versions[0]?.number ?? 0) + 1, definition: submission.definition,
    notes: submission.notes, publishedAt: new Date().toISOString(), withdrawnAt: null };
  state.entry = { ...(entry ?? { id: resourceId, kind: "plugin", key: submission.id, name, enabled: false, organizationIds: [], draft: null }),
    revision: (entry?.revision ?? 0) + 1, versions: [version, ...(entry?.versions ?? [])], currentVersionId: version.id, updatedAt: version.publishedAt };
  state.submission = { ...submission, resourceId, status: "published", revision: submission.revision + 1, publishedVersionId: version.id };
  return version;
}

/** Records a management change after the request has passed the revision guard. */
function managementChange(entry: Entry, operation: SystemPublicationEvent["operation"], versionId: string | null,
  details: Omit<NonNullable<SystemPublicationEvent["details"]>, "actorEmail">) {
  entry.revision++;
  entry.updatedAt = new Date().toISOString();
  state.history.unshift({ id: id(), resourceId: entry.id, versionId, userId: admin.userId, operation, at: entry.updatedAt,
    details: { ...details, actorEmail: admin.email } });
}

const api = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
  const { pathname, search, searchParams } = new URL(request.url);
  const method = request.method;
  if (pathname === "/api/__plugin-preview" && method === "POST") {
    const detailRead = searchParams.get("detail");
    if (detailRead === "ready" || detailRead === "slow" || detailRead === "fail") {
      state.detailRead = detailRead;
      return json({ detailRead });
    }
    const advance = searchParams.get("advance");
    if (advance === "publish" && state.submission.status === "pending") return json(publish(state));
    if (advance === "grant" && state.entry) {
      state.entry.organizationIds = [searchParams.get("organization") === "team" ? team.id : support.id];
      managementChange(state.entry, "organizations", null, { organizationIds: state.entry.organizationIds });
      return json(state.entry);
    }
    const next = searchParams.get("scenario") as Scenario;
    if (!scenarios.includes(next)) return failure(422, "unknown-scenario");
    scenario = next;
    state = seed(next);
    return json({ scenario });
  }
  if (pathname === "/api/__plugin-preview" && method === "GET") return json({ scenario, requests: state.requests,
    status: state.submission.status, resourceRevision: state.entry?.revision, enabled: state.entry?.enabled, organizationIds: state.entry?.organizationIds,
    currentVersionId: state.entry?.currentVersionId, versions: state.entry?.versions.map(({ id, definition, withdrawnAt }) => ({ id, packageVersion: definition.packageVersion, withdrawnAt })) });
  const actor = scenario === "member" || scenario === "org-admin" ? { userId: author.id, name: author.name, email: author.email, platformAdmin: false } : admin;
  if (pathname === "/api/me") return json(actor);
  if (pathname === "/api/account-sessions") return json([]);
  const account = request.headers.get("X-Mothership-Account") ?? undefined;
  const denied = (status: number, code: string) => {
    state.requests.push({ method, path: pathname, account: actor.userId, status });
    return failure(status, code);
  };
  if (account !== actor.userId) return denied(409, "ACCOUNT_CHANGED");
  if (pathname === "/api/organizations") return json(actor.platformAdmin ? [team, support] : [{ ...team, role: scenario === "org-admin" ? "admin" : "member" }]);
  if (pathname === "/api/knowledge/service") return json({ configured: false });
  if (pathname.endsWith("/sandboxes")) return json([]);
  if (pathname === "/api/users") return json([author]);
  if (pathname.startsWith("/api/plugins") && !actor.platformAdmin) return denied(403, "admin-required");
  const body = ["POST", "PATCH", "DELETE"].includes(method) ? await request.json() : undefined;
  const { entry, submission, detailRead } = state;
  const detail = method === "GET" && pathname === `/api/plugins/${resourceId}`;
  const readsResource = detail || method === "GET" && pathname === "/api/plugins";
  state.requests.push({ method, path: pathname + search, account, body, ...(readsResource && { resourceRevision: entry?.revision }),
    ...(detail && { detailRead }) });
  if (method === "GET" && pathname === "/api/skills") return json([state.skill]);
  if (method === "POST" && pathname === `/api/skills/${skillId}/impact`) return json([]);
  if (method === "PATCH" && pathname === `/api/skills/${skillId}/organizations`) {
    if (body?.revision !== state.skill.revision) return failure(409, "revision-changed");
    state.skill = { ...state.skill, organizationIds: body.organizationIds, revision: state.skill.revision + 1 };
    return json(state.skill);
  }
  if (pathname === "/api/plugins") return json(entry ? [entry] : []);
  if (pathname === "/api/plugins/submissions") return json([submission, ...state.previous]);
  if (pathname === `/api/plugins/submissions/${submission.id}`) return json(submission);
  if (detail && entry) {
    if (detailRead === "slow") await Bun.sleep(2400);
    if (detailRead === "fail") return failure(503, "submission-service-unavailable", "插件详情服务暂不可用");
    return json(entry);
  }
  if (pathname === `/api/plugins/${resourceId}/history` && entry) return json([...state.history, ...entry.versions.map(version => ({
    id: version.id, resourceId, versionId: version.id, userId: admin.userId, operation: "publish", at: version.publishedAt,
    details: { actorEmail: admin.email, versionNumber: version.number },
  } satisfies SystemPublicationEvent))]);
  if (entry && (method === "PATCH" || method === "DELETE" || method === "POST") && pathname.startsWith(`/api/plugins/${resourceId}/`)) {
    const path = pathname.slice(`/api/plugins/${resourceId}`.length);
    const grant = method === "PATCH" && path === "/organizations";
    const enable = method === "PATCH" && path === "/enabled";
    const version = method === "PATCH" ? undefined
      : entry.versions.find(({ id }) => path === `/versions/${id}${method === "POST" ? "/restore" : ""}`);
    if (!grant && !enable && !version) return failure(404, "not-found");
    if (grant && body?.organizationIds !== null && (!Array.isArray(body?.organizationIds) ||
      !body.organizationIds.every((org: unknown) => org === team.id || org === support.id))) return failure(422, "invalid-organization");
    if (enable && typeof body?.enabled !== "boolean") return failure(422, "invalid-enabled");
    if (Object.keys(body ?? {}).length !== (grant || enable ? 2 : 1)) return failure(422, "invalid-management-input");
    await Bun.sleep(1000);
    if (state.entry !== entry || body?.revision !== entry.revision) return failure(409, "revision-changed", "资源修订已变化");
    if (!grant && scenario === "action-failure" && !state.injected) {
      state.injected = true;
      return failure(503, "submission-service-unavailable", "发布服务暂不可用");
    }
    if (grant) {
      entry.organizationIds = body.organizationIds;
      managementChange(entry, "organizations", null, { organizationIds: entry.organizationIds });
    } else if (enable) {
      entry.enabled = body.enabled;
      managementChange(entry, "enabled", null, { enabled: entry.enabled });
    } else if (version) {
      const withdraw = method === "DELETE";
      version.withdrawnAt = withdraw ? new Date().toISOString() : null;
      managementChange(entry, withdraw ? "withdraw" : "restore", version.id, { versionNumber: version.number });
    }
    return json(version ?? entry);
  }
  const requestedVersion = entry?.versions.find(version => pathname === `/api/plugins/${resourceId}/versions/${version.id}/file`);
  if (pathname === `/api/plugins/submissions/${submission.id}/file` || requestedVersion) {
    const files = requestedVersion?.definition.files ?? submission.definition.files;
    const file = files.find(file => file.path === searchParams.get("path"));
    if (!file) return failure(404, "file-not-found");
    const contents: Record<string, string> = requestedVersion && requestedVersion.id === state.previous[0]?.publishedVersionId ? oldContents : state.contents;
    const text = contents[file.path]!;
    if (searchParams.has("download")) return new Response(text, { headers: { "Content-Type": "application/octet-stream", "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff", "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(file.path.split("/").at(-1)!)}` } });
    return json({ ...file, text: text.includes("\u0000") ? null : text });
  }
  const approve = pathname === `/api/plugins/submissions/${submission.id}/approve`;
  if (method === "POST" && (approve || pathname === `/api/plugins/submissions/${submission.id}/reject`)) {
    const decision = body as PluginApprovalInput | PluginRejectionInput;
    if (!decision?.operationId) return failure(422, "invalid-review-input");
    const receipt = state.receipts.get(decision.operationId);
    if (receipt) return JSON.stringify(receipt.body) === JSON.stringify(body) ? json(receipt.reply) : failure(409, "operation-conflict");
    if (scenario === "conflict" && approve && entry && !state.injected) {
      state.injected = true;
      entry.revision++;
      entry.organizationIds = [support.id];
    }
    await Bun.sleep(approve ? 1750 : 850);
    if (state.submission !== submission || submission.status !== "pending" || decision.submissionRevision !== submission.revision)
      return failure(409, "submission-changed");
    if (approve) {
      const input = decision as PluginApprovalInput;
      if (Object.keys(input).length !== 5 || input.submissionId !== submission.id || input.artifactSha256 !== submission.definition.sha256)
        return failure(422, "invalid-review-input");
      if (input.resourceRevision !== (entry?.revision ?? null)) return failure(409, "resource-revision-changed");
      const version = publish(state);
      state.receipts.set(input.operationId, { body, reply: version });
      return scenario === "publish-failure" ? failure(503, "submission-service-unavailable") : json(version);
    }
    const input = decision as PluginRejectionInput;
    if (Object.keys(input).length !== 3 || !input.reason?.trim()) return failure(422, "invalid-rejection-reason");
    const rejected = { ...submission, status: "rejected" as const, reason: input.reason, revision: submission.revision + 1 };
    state.submission = rejected;
    state.receipts.set(input.operationId, { body, reply: rejected });
    return scenario === "reject-failure" ? failure(503, "submission-service-unavailable") : json(rejected);
  }
  return failure(404, "not-found");
} });

// Vite opens the real console entry and proxy. Only the network boundary above is a fixture.
const webPort = process.env.PLUGIN_CONSOLE_PREVIEW_PORT ?? "4185";
const vite = Bun.spawn(["bun", "run", "vite", "web", "--config", "web/vite.config.ts"], {
  cwd: fileURLToPath(new URL("../../", import.meta.url)), stdin: "ignore", stdout: "inherit", stderr: "inherit",
  env: { ...process.env, WEB_HOST: "127.0.0.1", WEB_PORT: webPort, VITE_API_TARGET: api.url.origin },
});
console.log(`Plugin console preview: http://127.0.0.1:${webPort}/plugins`);
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => vite.kill());
const status = await vite.exited;
await api.stop(true);
process.exitCode = status;
