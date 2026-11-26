import { constants } from "node:fs";
import { mkdir, open } from "node:fs/promises";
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

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  await prepareData("/data", 1000, 1000);
  process.setgroups([]);
  process.setgid(1000);
  process.setuid(1000);
  process.env.HOME = "/data/home";
  process.chdir("/data/workspace");
  await import("./relay.mjs");
}
