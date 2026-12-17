#!/bin/sh
# Executed inside the Compose node. Probe only a fresh UUID owned by this invocation.
set -eu
# Keep standalone scripts usable in minimal images and without a host Bun installation.
case "${LC_ALL:-${LC_MESSAGES:-${LANG:-en}}}" in
  [Ee][Nn]|[Ee][Nn][-_.@]*) language=en ;;
  *) language=zh ;;
esac
fail() {
  if [ "$language" = en ]; then printf '%s\n' "$3" >&2; else printf '%s\n' "$2" >&2; fi
  exit "$1"
}
# Keep the shell's own missing-argument status (which varies between sh implementations).
if [ "$language" = en ]; then
  image=${1:?Provide the deployed DSH image.}
else
  image=${1:?请提供已部署的 DSH 镜像。}
fi
for parent in /workspace /workspace/workspaces; do
  [ ! -L "$parent" ] && [ -d "$parent" ] && [ "$(stat -c '%u:%g:%a' "$parent" 2>/dev/null)" = "0:0:755" ] ||
    fail 1 '工作台父目录必须是真实目录，属主和权限应为 root:root 0755。' 'Workspace parent must be a real, operator-owned directory (root:root 0755).'
done
uuid=$(cat /proc/sys/kernel/random/uuid 2>/dev/null) || fail "$?" '无法生成探测标识，请检查节点内核。' 'Cannot generate a probe ID. Check the node kernel.'
echo "$uuid" | grep -Eq '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' || fail "$?" '探测标识无效，请检查节点内核。' 'Invalid probe ID. Check the node kernel.'
workspace=/workspace/workspaces/$uuid
mkdir -m 0700 "$workspace" 2>/dev/null || fail "$?" '无法创建探测目录，请检查卷权限和剩余空间。' 'Cannot create the probe directory. Check volume permissions and free space.'
probe=$workspace/data
mkdir -m 0700 "$probe" 2>/dev/null || {
  status=$?
  rmdir "$workspace" 2>/dev/null || true
  fail "$status" '无法创建探测目录，请检查卷权限和剩余空间。' 'Cannot create the probe directory. Check volume permissions and free space.'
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
    fail "$status" '探测目录清理失败，请检查工作台卷。' 'Probe cleanup failed. Check the workspace volume.'
  }
  if [ "$status" -eq 0 ]; then
    echo "Verified UID 1000 persistence across two containers on the local Compose node."
  fi
  exit "$status"
}
trap finish EXIT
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
      }' "$action" "$uuid" 2>/dev/null || {
    status=$?
    if [ "$action" = write ]; then
      fail "$status" '写入探测失败，请检查 DSH 镜像、挂载和 UID 1000 写权限。' 'Write probe failed. Check the DSH image, mount and UID 1000 write access.'
    fi
    fail "$status" '读取探测失败，请核对跨容器挂载和 UID 1000 读权限。' 'Read probe failed. Check the shared mount and UID 1000 read access.'
  }
done
