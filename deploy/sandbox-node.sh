#!/bin/sh
set -eu

# A named bridge forwards DNS through the node instead of falling back to public resolvers.
docker network inspect mothership-sandboxes >/dev/null 2>&1 ||
  docker network create mothership-sandboxes >/dev/null

exec opensandbox-server --config /etc/opensandbox/sandbox.toml
