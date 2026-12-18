import { SkillLimitError } from "../errors";
import { IdentityError } from "@mothership/identity";
import { PublicationError, requirePublicationPermission, uuid } from "@mothership/publications";
import { Elysia, t } from "elysia";
import { isSkillManifest, skillArtifactName, type SkillDefinition } from "../../contracts";
import type { SkillsDependencies } from "..";
import type { SkillArtifacts } from "../repositories/artifacts";
import { skillZip } from "../services/archive";
import { legacyFiles, requireSkillPath, skillLimits } from "../services/definition";
import type { createSkillPackages } from "../services/packages";
import { checkSkillPublication, type createSkillPublications } from "../services/publications";

const path = "/api/skills";
const resourceParams = t.Object({ id: uuid });
const versionParams = t.Object({ id: uuid, versionId: uuid });
const runtimeParams = t.Object({ versionId: uuid });
const fileQuery = t.Object({ path: t.String({ minLength: 1, maxLength: 1024 }), preview: t.Optional(t.Literal("image")) });
const draftQuery = t.Object({ revision: t.Optional(t.Integer({ minimum: 1 })) });
const baseHeaders = {
  "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox; default-src 'none'",
};

function disposition(name: string, inline = false) {
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (char) => "%" + char.charCodeAt(0).toString(16).toUpperCase());
  return (inline ? "inline" : "attachment") + "; filename*=UTF-8''" + encoded;
}

const imageTypes: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif", svg: "image/svg+xml",
};

function fileResponse(filename: string, bytes: Buffer, image: boolean) {
  const extension = filename.split(".").at(-1)!.toLowerCase();
  const type = image && Object.hasOwn(imageTypes, extension) ? imageTypes[extension] : undefined;
  return new Response(new Uint8Array(bytes), { headers: { ...baseHeaders,
    "Content-Type": type ?? "application/octet-stream", "Content-Length": String(bytes.length),
    "Content-Disposition": disposition(filename.split("/").at(-1)!, !!type) } });
}

async function multipart(request: Request) {
  const contentType = request.headers.get("Content-Type");
  if (!contentType?.startsWith("multipart/form-data;")) throw new PublicationError(415, "请选择文件夹或 ZIP", "SKILL_UPLOAD_FORMAT");
  if (!request.body) throw new PublicationError(400, "上传表单无效", "SKILL_FORM_INVALID");
  // Multipart adds file headers and path metadata beyond the enforced file-byte limit.
  const maxBody = skillLimits.batch + 56 * 1024 * 1024;
  const tooLarge = () => new SkillLimitError("SKILL_BATCH_SIZE_LIMIT", { maxBytes: skillLimits.batch });
  if (Number(request.headers.get("Content-Length")) > maxBody) throw tooLarge();
  let bytes = 0;
  const stream = request.body.pipeThrough(new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
    transform(chunk, controller) {
      bytes += chunk.byteLength;
      if (bytes > maxBody) throw tooLarge();
      controller.enqueue(chunk);
    },
  }));
  let form: FormData;
  try { form = await new Response(stream, { headers: { "Content-Type": contentType } }).formData(); }
  catch (error) {
    if (error instanceof PublicationError) throw error;
    throw new PublicationError(400, "上传表单无效", "SKILL_FORM_INVALID");
  }
  const files = form.getAll("files");
  const pathsField = form.get("paths");
  let paths: unknown;
  try { paths = typeof pathsField === "string" ? JSON.parse(pathsField) : null; }
  catch { throw new PublicationError(422, "文件路径清单无效", "SKILL_PATHS_INVALID"); }
  if (!files.every((file) => file instanceof File) || !Array.isArray(paths) || !paths.every((item) => typeof item === "string"))
    throw new PublicationError(422, "文件路径清单无效", "SKILL_PATHS_INVALID");
  return { files, paths: paths as string[] };
}

/** Starts imports and serves read-only package bytes under admin or workspace authorization. */
export function createSkillPackageRoutes({ identity, access, allowRuntimeVersion, dependencyImpact, dependencyReferences, store, packages, artifacts }:
  Pick<SkillsDependencies, "identity" | "access" | "allowRuntimeVersion" | "dependencyImpact" | "dependencyReferences"> & {
  store: ReturnType<typeof createSkillPublications>;
  packages: ReturnType<typeof createSkillPackages>;
  artifacts: SkillArtifacts;
}) {
  const admin = async (request: Request) => {
    const actor = await identity.actor(request.headers);
    if (!actor) throw new PublicationError(401, "Sign in required", "SIGN_IN_REQUIRED");
    requirePublicationPermission(actor, "skill.read");
    return actor;
  };
  const notFound = () => new PublicationError(404, "找不到 Skill 版本", "SKILL_VERSION_MISSING");
  const definition = async (request: Request, id: string, versionId?: string, revision?: number) => {
    const entry = await store.get(await admin(request), id);
    if (!entry) throw notFound();
    if (revision !== undefined && entry.draft?.revision !== revision)
      throw new PublicationError(409, "草稿已变更，请刷新后重新查看或下载。", "SKILL_DRAFT_CHANGED");
    const version = versionId ? entry.versions.find((item) => item.id === versionId) : entry.draft;
    if (!version) throw notFound();
    const key = "number" in version ? "enterprise-" + entry.key + "-v" + version.number : entry.key;
    return { key, definition: version.definition };
  };
  const bytesOf = async (value: SkillDefinition, key: string, file: string) => {
    requireSkillPath(file);
    if (!isSkillManifest(value)) {
      const bytes = legacyFiles(value, key).get(file);
      if (bytes) return bytes;
    } else {
      const entry = value.files.find(({ path }) => path === file);
      if (entry) return artifacts.read(value, entry);
    }
    throw new PublicationError(404, "找不到 Skill 文件", "SKILL_FILE_MISSING");
  };
  const readFile = async (request: Request, id: string, query: { path: string; preview?: "image"; revision?: number }, versionId?: string) => {
    const current = await definition(request, id, versionId, versionId ? undefined : query.revision);
    return fileResponse(query.path, await bytesOf(current.definition, current.key, query.path), query.preview === "image");
  };
  const archive = async (request: Request, id: string, versionId?: string, revision?: number) => {
    const current = await definition(request, id, versionId, revision);
    const { definition: value, key } = current;
    const files: { path: string; bytes: Buffer }[] = [];
    if (isSkillManifest(value)) {
      for (const member of value.files) files.push({ path: member.path, bytes: await artifacts.read(value, member) });
    } else {
      for (const [path, bytes] of legacyFiles(value, key)) files.push({ path, bytes });
    }
    const name = isSkillManifest(value) ? value.name : key;
    return new Response(skillZip(name, files), { headers: { ...baseHeaders,
      "Content-Type": "application/zip", "Content-Disposition": disposition(name + ".zip") } });
  };

  return new Elysia({ name: "mothership.skill-packages" })
    .onError(({ error, status }) => {
      if (error instanceof PublicationError || error instanceof IdentityError) return status(error.status, { error: error.message, code: error.code, ...(error instanceof SkillLimitError && { params: error.params }) });
    })
    .post(path + "/inspect", async ({ request, query }) => {
      const actor = await admin(request);
      const { files, paths } = await multipart(request);
      return packages.inspect(actor, files, paths, query.target);
    }, { parse: "none", query: t.Object({ target: t.Optional(uuid) }) })
    .post(path + "/import", async ({ request, body }) => ({
      results: await packages.import(await admin(request), body.uploadId, body.selections),
    }), { body: t.Object({ uploadId: uuid, selections: t.Array(t.Object({ id: uuid }), { minItems: 1, maxItems: skillLimits.packages }) }) })
    .post(path + "/:id/impact", async ({ request, params, body }) => {
      const actor = await admin(request);
      const entry = await store.get(actor, params.id);
      if (!entry) throw notFound();
      const { revision, ...proposed } = body;
      if (entry.revision !== revision) throw new PublicationError(409, "Skill 已有变更，请刷新后重试", "SKILL_REVISION_CHANGED");
      const versionIds = entry.versions.map(({ id }) => id);
      if (proposed.withdrawnVersionId && !versionIds.includes(proposed.withdrawnVersionId)) throw notFound();
      return await dependencyImpact?.(actor, versionIds, proposed) ?? [];
    }, { params: resourceParams, body: t.Object({
      revision: t.Integer({ minimum: 1 }),
      userIds: t.Optional(t.Array(t.String({ minLength: 1, maxLength: 256 }), { maxItems: 10_000 })),
      organizationIds: t.Optional(t.Nullable(t.Array(uuid, { maxItems: 10_000 }))),
      enabled: t.Optional(t.Boolean()),
      withdrawnVersionId: t.Optional(uuid),
    }) })
    .get(path + "/:id/references", async ({ request, params }) => {
      const actor = await admin(request);
      const entry = await store.get(actor, params.id);
      if (!entry) throw new PublicationError(404, "找不到 Skill", "SKILL_MISSING");
      return await dependencyReferences?.(actor, entry.versions.map(({ id }) => id)) ?? [];
    }, { params: resourceParams })
    .post(path + "/:id/draft/check", async ({ request, params, body }) => {
      const entry = await store.get(await admin(request), params.id);
      if (!entry?.draft) throw new PublicationError(404, "找不到 Skill 草稿", "SKILL_DRAFT_MISSING");
      if (entry.revision !== body.revision) throw new PublicationError(409, "Skill 已有变更，请刷新后重试", "SKILL_REVISION_CHANGED");
      const current = entry.versions.find(({ id }) => id === entry.currentVersionId);
      const manifest = await checkSkillPublication(artifacts, entry.draft.definition, skillArtifactName(entry.key, entry.id), current?.definition);
      return { fileCount: manifest.files.length };
    }, { params: resourceParams, body: t.Object({ revision: t.Integer({ minimum: 1 }) }) })
    .get(path + "/:id/draft/file", ({ request, params, query }) => readFile(request, params.id, query),
      { params: resourceParams, query: t.Object({ ...fileQuery.properties, ...draftQuery.properties }) })
    .get(path + "/:id/draft/archive", ({ request, params, query }) => archive(request, params.id, undefined, query.revision),
      { params: resourceParams, query: draftQuery })
    .get(path + "/:id/versions/:versionId/file", ({ request, params, query }) => readFile(request, params.id, query, params.versionId),
      { params: versionParams, query: fileQuery })
    .get(path + "/:id/versions/:versionId/archive", ({ request, params }) => archive(request, params.id, params.versionId), { params: versionParams })
    .get("/api/v1/runtime/skills/:versionId/file", async ({ request, params, query, set }) => {
      set.headers["Cache-Control"] = baseHeaders["Cache-Control"];
      const scope = await access?.(request);
      if (!scope) throw new PublicationError(403, "Workspace not authorized", "SKILL_ACCESS_DENIED");
      const authorize = async () => {
        const active = await store.visible(scope, params.versionId);
        if (!active || active.resource.currentVersionId !== params.versionId && !await allowRuntimeVersion?.(scope, params.versionId))
          throw notFound();
        return active;
      };
      const active = await authorize();
      const key = "enterprise-" + active.resource.key + "-v" + active.version.number;
      const bytes = await bytesOf(active.version.definition, key, query.path);
      await authorize();
      return fileResponse(query.path, bytes, false);
    }, { params: runtimeParams, query: fileQuery });
}
