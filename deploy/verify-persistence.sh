#!/bin/sh
# Executed inside the Compose node. Probe only a fresh UUID owned by this invocation.
set -eu
image=${1:?Expected the deployed DSH image}
for parent in /workspace /workspace/workspaces; do
  [ ! -L "$parent" ] && [ -d "$parent" ] && [ "$(stat -c '%u:%g:%a' "$parent")" = "0:0:755" ] ||
    { echo "Workspace parent must be a real, operator-owned directory (root:root 0755)" >&2; exit 1; }
done
uuid=$(cat /proc/sys/kernel/random/uuid)
echo "$uuid" | grep -Eq '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
workspace=/workspace/workspaces/$uuid
mkdir -m 0700 "$workspace"
probe=$workspace/data
mkdir -m 0700 "$probe"
cleanup() {
  # Remove only the probe's known files and empty directories, including on failed verification.
  for sub in home workspace agents; do
    if [ -d "$probe/$sub" ] && [ ! -L "$probe/$sub" ]; then
      rm -f "$probe/$sub/.persistence-probe"
      rmdir "$probe/$sub" || return 1
    fi
  done
  rmdir "$probe"
  rmdir "$workspace"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
for action in write read; do
  docker run --rm --network none --mount "type=bind,src=$probe,dst=/data" --entrypoint node "$image" \
    --input-type=module -e '
      import { prepareData } from "/opt/mothership/bootstrap.mjs";
      import { readFileSync, writeFileSync } from "node:fs";
      await prepareData("/data", 1000, 1000);
      process.setgroups([]); process.setgid(1000); process.setuid(1000);
      for (const sub of ["home","workspace","agents"]) {
        const path = "/data/" + sub + "/.persistence-probe";
        if (process.argv[1] === "write") writeFileSync(path, process.argv[2], { flag: "wx" });
        else if (readFileSync(path, "utf8") !== process.argv[2]) throw new Error("Probe mismatch");
      }' "$action" "$uuid"
done
cleanup
trap - EXIT HUP INT TERM
echo "Verified UID 1000 persistence across two containers on the local Compose node."
