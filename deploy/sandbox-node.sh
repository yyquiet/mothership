#!/bin/sh
set -eu
fail() {
  printf '[%s] %s\n' "$2" "$3" >&2
  exit "$1"
}

protect() {
  code=$1
  shift
  "$@" 2>/dev/null || fail "$?" "$code" 'Cannot secure the workspace parent. Check mounts and administrator permissions.'
}

# Harden the exclusive parent before opening its child. Never traverse a member volume.
set -- /workspace
if [ "${MOTHERSHIP_NODE_KIND:-workspace}" = workspace ]; then set -- "$@" /workspace/workspaces; fi
for parent in "$@"; do
  [ ! -L "$parent" ] || fail 1 SANDBOX_NODE_PARENT_SYMLINK 'Workspace parent is a symbolic link. Use a real directory.'
  if [ ! -e "$parent" ]; then protect SANDBOX_NODE_PARENT_MKDIR_FAILED mkdir -m 0755 "$parent"; fi
  [ -d "$parent" ] || fail 1 SANDBOX_NODE_PARENT_NOT_DIRECTORY 'Workspace parent is not a directory. Check volume mounts.'
  protect SANDBOX_NODE_PARENT_CHOWN_FAILED chown 0:0 "$parent"
  protect SANDBOX_NODE_PARENT_CHMOD_FAILED chmod 0755 "$parent"
done

# A named bridge forwards DNS through the node instead of falling back to public resolvers.
docker network inspect mothership-sandboxes >/dev/null 2>&1 ||
  docker network create mothership-sandboxes >/dev/null 2>&1 ||
  fail "$?" SANDBOX_NODE_NETWORK_CREATE_FAILED 'Cannot create the sandbox network. Check Docker and bridge settings.'

command -v opensandbox-server >/dev/null 2>&1 || fail 127 SANDBOX_NODE_SERVER_MISSING 'OpenSandbox server missing. Check the node image.'
exec opensandbox-server --config /etc/opensandbox/sandbox.toml
