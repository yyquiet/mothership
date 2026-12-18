#!/bin/sh
# Executed inside the Compose node. Probe only a fresh UUID owned by this invocation.
set -eu
fail() {
  printf '[%s] %s\n' "$2" "$3" >&2
  exit "$1"
}
# Keep the shell's own missing-argument status (which varies between sh implementations).
if [ -z "${1:-}" ]; then
  ( : "${1:?}" ) 2>/dev/null || fail "$?" PERSISTENCE_IMAGE_MISSING 'Provide the deployed DSH image.'
fi
image=$1
for parent in /workspace /workspace/workspaces; do
  [ ! -L "$parent" ] && [ -d "$parent" ] && [ "$(stat -c '%u:%g:%a' "$parent" 2>/dev/null)" = "0:0:755" ] ||
    fail 1 PERSISTENCE_PARENT_UNSAFE 'Workspace parent must be a real, operator-owned directory (root:root 0755).'
done
uuid=$(cat /proc/sys/kernel/random/uuid 2>/dev/null) || fail "$?" PERSISTENCE_ID_GENERATION_FAILED 'Cannot generate a probe ID. Check the node kernel.'
echo "$uuid" | grep -Eq '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' || fail "$?" PERSISTENCE_ID_INVALID 'Invalid probe ID. Check the node kernel.'
workspace=/workspace/workspaces/$uuid
mkdir -m 0700 "$workspace" 2>/dev/null || fail "$?" PERSISTENCE_WORKSPACE_CREATE_FAILED 'Cannot create the probe directory. Check volume permissions and free space.'
probe=$workspace/data
mkdir -m 0700 "$probe" 2>/dev/null || {
  status=$?
  rmdir "$workspace" 2>/dev/null || true
  fail "$status" PERSISTENCE_DIRECTORY_CREATE_FAILED 'Cannot create the probe directory. Check volume permissions and free space.'
}
cleanup() {
  # Remove only the probe's known files and empty directories, including on failed verification.
  for sub in home workspace agents; do
    if [ -d "$probe/$sub" ] && [ ! -L "$probe/$sub" ]; then
      rm -f "$probe/$sub/.persistence-probe" || return 1
      rmdir "$probe/$sub" || return 1
    fi
  done
  rmdir "$probe" || return 1
  rmdir "$workspace"
}
finish() {
  status=$?
  trap - EXIT
  cleanup 2>/dev/null || {
    cleanup_status=$?
    if [ "$status" -eq 0 ]; then status=$cleanup_status; fi
    fail "$status" PERSISTENCE_CLEANUP_FAILED 'Probe cleanup failed. Check the workspace volume.'
  }
  if [ "$status" -eq 0 ]; then
    echo "Verified UID 1000 persistence across two containers on the local Compose node."
  fi
  exit "$status"
}
trap finish EXIT
trap 'fail 1 PERSISTENCE_INTERRUPTED "Persistence check interrupted."' HUP INT TERM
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
      }' "$action" "$uuid" 2>/dev/null || {
    status=$?
    if [ "$action" = write ]; then
      fail "$status" PERSISTENCE_WRITE_FAILED 'Write probe failed. Check the DSH image, mount and UID 1000 write access.'
    fi
    fail "$status" PERSISTENCE_READ_FAILED 'Read probe failed. Check the shared mount and UID 1000 read access.'
  }
done
