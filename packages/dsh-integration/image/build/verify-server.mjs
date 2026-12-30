// Run from a read-only checkout mounted into the candidate server before starting any services.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { lockedDependencies, resolveTarget, serverTarget } from "../../build.mjs";

const target = resolveTarget();
const json = async path => JSON.parse(await readFile(path, "utf8"));
const built = await json("/opt/dsh-target.json");
const integration = "/app/packages/dsh-integration";
const release = "/app/releases/cloud-dsh/current";
const descriptor = await json(release + "/release.json");
const bundle = await readFile(release + "/managed.tar.gz");
const { files } = await json(integration + "/image/standalone.json");
const expected = serverTarget(target, integration + "/dist/plugin-image-catalog.json");
if (built.version !== target.version || built.digest !== expected.digest || built.catalogDigest !== expected.catalogDigest ||
    descriptor.dshVersion !== target.version || descriptor.bytes !== bundle.length ||
    createHash("sha256").update(bundle).digest("hex") !== descriptor.sha256 ||
    JSON.parse(files["package.json"]).dependencies["@deepseek-ai/dsh"] !== target.version ||
    files["package-lock.json"] !== lockedDependencies(target, "standalone").text)
  throw Error("[STACK_DSH_SERVER_MISMATCH] Rebuild the server for the selected DSH target.");
