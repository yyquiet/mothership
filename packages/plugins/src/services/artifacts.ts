import type { ObjectStore } from "@mothership/oss";
import type { PluginDefinition, PluginFilePreview } from "../../contracts";
import type { submissionRepository } from "../repositories/submissions";
import { defaultArchiveLimits, readPluginArchive } from "./archive";
import { SubmissionError } from "./submission-types";
import { observeStream } from "./upload-stream";

/** Private object bytes are size and digest checked before release; callers recheck identity and publication on delivery. */
export function artifactService(repo: ReturnType<typeof submissionRepository>, objects: ObjectStore | null) {
  async function bytes(definition: PluginDefinition, signal: AbortSignal) {
    const artifact = await repo.artifact(definition.artifactId);
    if (
      !objects ||
      artifact?.status !== "ready" ||
      artifact.sha256 !== definition.sha256 ||
      artifact.size !== definition.size ||
      definition.size > defaultArchiveLimits.compressedBytes
    )
      throw new SubmissionError(503, "artifact-unavailable");
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(60000)]);
    const object = await objects.read(artifact.objectKey, deadline);
    const stream = observeStream(object.body, deadline, {
      expectedSize: definition.size,
      expectedSha256: definition.sha256,
    });
    try {
      if (object.metadata.size !== definition.size) throw Error("size");
      return new Uint8Array(await new Response(stream.body).arrayBuffer());
    } catch {
      throw new SubmissionError(503, "artifact-unavailable");
    } finally {
      stream.close();
    }
  }
  return {
    async download(definition: PluginDefinition, signal: AbortSignal, recheck: () => Promise<unknown>) {
      const body = await bytes(definition, signal);
      await recheck();
      return new Response(body, {
        headers: {
          "Content-Type": "application/octet-stream",
          "Content-Length": String(body.length),
          "Content-Disposition": "attachment; filename=plugin.tgz",
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
          "X-Content-Sha256": definition.sha256,
        },
      });
    },
    async file(definition: PluginDefinition, path: string, signal: AbortSignal, download: boolean): Promise<Response> {
      const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
      const preview = (file: PluginFilePreview) => Response.json(file, { headers });
      const declared = definition.files.find((file) => file.path === path);
      if (!declared) throw new SubmissionError(404, "file-not-found");
      if (!download && declared.size > 256 * 1024) return preview({ ...declared, text: null });
      const archive = await readPluginArchive(await bytes(definition, signal), { signal });
      const file = archive.files.get(path);
      if (!file || file.sha256 !== declared.sha256 || file.bytes.length !== declared.size)
        throw new SubmissionError(503, "artifact-unavailable");
      if (download) {
        const filename = encodeURIComponent(path.split("/").at(-1)!).replace(
          /['()*]/g,
          (char) => "%" + char.charCodeAt(0).toString(16),
        );
        return new Response(new Uint8Array(file.bytes), {
          headers: {
            ...headers,
            "Content-Type": "application/octet-stream",
            "Content-Length": String(file.bytes.length),
            "X-Content-Sha256": file.sha256,
            "Content-Disposition": "attachment; filename=file; filename*=UTF-8''" + filename,
          },
        });
      }
      let text: string | null = null;
      try {
        if (!file.bytes.includes(0)) text = new TextDecoder("utf-8", { fatal: true }).decode(file.bytes);
      } catch {
        /* Binary preview carries metadata only. */
      }
      return preview({ ...declared, text });
    },
  };
}
