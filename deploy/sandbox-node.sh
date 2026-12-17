#!/bin/sh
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

protect() {
  "$@" 2>/dev/null || fail "$?" '无法保护工作台父目录，请核对挂载和管理员权限。' 'Cannot secure the workspace parent. Check mounts and administrator permissions.'
}

# Harden the exclusive parent before opening its child. Never traverse a member volume.
set -- /workspace
if [ "${MOTHERSHIP_NODE_KIND:-workspace}" = workspace ]; then set -- "$@" /workspace/workspaces; fi
for parent in "$@"; do
  [ ! -L "$parent" ] || fail 1 '工作台父目录是符号链接，请使用真实目录。' 'Workspace parent is a symbolic link. Use a real directory.'
  if [ ! -e "$parent" ]; then protect mkdir -m 0755 "$parent"; fi
  [ -d "$parent" ] || fail 1 '工作台父路径不是目录，请检查卷挂载。' 'Workspace parent is not a directory. Check volume mounts.'
  protect chown 0:0 "$parent"
  protect chmod 0755 "$parent"
done

# A named bridge forwards DNS through the node instead of falling back to public resolvers.
docker network inspect mothership-sandboxes >/dev/null 2>&1 ||
  docker network create mothership-sandboxes >/dev/null 2>&1 ||
  fail "$?" '无法创建沙盒网络，请检查 Docker 和网桥设置。' 'Cannot create the sandbox network. Check Docker and bridge settings.'

command -v opensandbox-server >/dev/null 2>&1 || fail 127 '找不到 OpenSandbox 服务，请检查节点镜像。' 'OpenSandbox server missing. Check the node image.'
exec opensandbox-server --config /etc/opensandbox/sandbox.toml
