#!/bin/sh
set -eu

# Harden the exclusive parent before opening its child. Never traverse a member volume.
set -- /workspace
if [ "${MOTHERSHIP_NODE_KIND:-workspace}" = workspace ]; then set -- "$@" /workspace/workspaces; fi
for parent in "$@"; do
  [ ! -L "$parent" ] || { echo "Workspace parent is a symbolic link" >&2; exit 1; }
  if [ ! -e "$parent" ]; then mkdir -m 0755 "$parent"; fi
  [ -d "$parent" ] || { echo "Workspace parent is not a directory" >&2; exit 1; }
  chown 0:0 "$parent"
  chmod 0755 "$parent"
done

# A named bridge forwards DNS through the node instead of falling back to public resolvers.
docker network inspect mothership-sandboxes >/dev/null 2>&1 ||
  docker network create mothership-sandboxes >/dev/null

exec opensandbox-server --config /etc/opensandbox/sandbox.toml
