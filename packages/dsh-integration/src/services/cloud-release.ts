import { createHash } from "node:crypto";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import type { DshReleaseDescriptor } from "../../contracts";

const compressionLimit = 64 * 1024 * 1024;

/** Checks the deployment metadata against the sealed artifact before enabling cloud release routes. */
export async function readCloudDshRelease(directory: string) {
  const manifest = Bun.file(join(directory, "release.json"));
  const artifact = Bun.file(join(directory, "managed.tar.gz"));
  if (!await manifest.exists() || manifest.size > 4096 || !await artifact.exists() ||
      artifact.size < 1 || artifact.size > compressionLimit) {
    throw new Error("Cloud DSH release is missing or oversized in " + directory);
  }

  const descriptor: DshReleaseDescriptor = await manifest.json();
  const bytes = await artifact.bytes();
  if (descriptor?.format !== 1 || Object.keys(descriptor).length !== 5 ||
      descriptor.bootstrapApi !== 1 ||
      typeof descriptor.dshVersion !== "string" || !/^[0-9][a-zA-Z0-9.+-]{0,63}$/.test(descriptor.dshVersion) ||
      descriptor.bytes !== bytes.byteLength || descriptor.sha256 !== createHash("sha256").update(bytes).digest("hex")) {
    throw new Error("Invalid cloud DSH release descriptor or digest");
  }

  const tar = gunzipSync(bytes, { maxOutputLength: 264 * 1024 * 1024 });
  const files = await new Bun.Archive(tar).files(["managed.json", "relay.mjs"]);
  if (!files.get("relay.mjs")?.size) throw new Error("Missing cloud DSH runtime entry");
  const embedded = files.get("managed.json");
  if (!embedded || embedded.size > 64 * 1024) throw new Error("Missing or oversized cloud DSH managed.json");
  const metadata = await embedded.json();
  if (metadata?.format !== descriptor.format || metadata.bootstrapApi !== descriptor.bootstrapApi ||
      metadata.dshVersion !== descriptor.dshVersion) {
    throw new Error("Cloud DSH managed.json does not match the release descriptor");
  }
  return { descriptor, bytes };
}
