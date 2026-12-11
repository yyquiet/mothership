import { constants } from "node:fs";
import { mkdir, open, readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/** Opens every direct directory without following links, then changes only the opened directory inodes. */
export async function prepareData(root, uid, gid) {
  const flags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
  const handles = [];
  try {
    handles.push(await open(root, flags));
    for (const name of ["home", "workspace", "agents"]) {
      const path = join(root, name);
      try { await mkdir(path, { mode: 0o700 }); }
      catch (error) { if (error.code !== "EEXIST") throw error; }
      handles.push(await open(path, flags));
    }
    for (const handle of handles) await handle.chown(uid, gid);
  } finally {
    await Promise.all(handles.map(handle => handle.close()));
  }
}

async function releaseConfig() {
  const {
    MOTHERSHIP_DSH_RELEASE_ORIGIN: origin, MOTHERSHIP_DSH_INITIAL_RELEASE: initial,
    MOTHERSHIP_DSH_INSTANCE_ID: instanceId,
  } = process.env;
  if (origin === undefined && initial === undefined && instanceId === undefined) return undefined;
  const { releaseInstance, releaseRoot } = await import("./cloud-release-install.mjs");
  const { startReleaseInstaller } = await import("./cloud-release-ipc.mjs");
  if (!origin || !instanceId || !releaseInstance.test(instanceId))
    throw new Error("Incomplete cloud DSH release configuration");
  const { version: dshVersion } = JSON.parse(await readFile(
    "/usr/local/lib/node_modules/@deepseek-ai/dsh/package.json", "utf8"));
  const uid = 10001;
  await mkdir(releaseRoot, { mode: 0o755, recursive: true });
  const directory = await open(releaseRoot, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    await directory.chown(uid, uid);
    await directory.chmod(0o755);
  } finally { await directory.close(); }
  return { initial, instanceId, dshVersion, installer: startReleaseInstaller({ uid, origin, dshVersion }) };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  await prepareData("/data", 1000, 1000);
  process.setgroups([]);
  const release = await releaseConfig();
  process.setgid(1000);
  process.setuid(1000);
  process.env.HOME = "/data/home";
  process.chdir("/data/workspace");
  const { startRelay } = await import("./relay.mjs");
  await startRelay(release);
}
