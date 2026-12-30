#!/bin/sh
# Use an isolated network for native fixtures with simulated model and platform services.
set -eu
cd "$(dirname "$0")/../../.."
image=${1:?Supply a locally built probes image}
network=$(docker network create --internal "dsh-check-$$")
trap 'docker network rm "$network" >/dev/null' EXIT
probe() {
  name=$1
  shift
  net=$network
  dest=/probe
  case "$name" in
    gateway-errors) dest=/opt/mothership/probe; net=none ;;
    subprocess|model-capabilities) net=none ;;
  esac
  docker run --pull=never --rm --user 1000:1000 --network "$net" --dns 127.0.0.1 --cap-drop ALL \
    --entrypoint node -e MOTHERSHIP_TEST_DISPOSABLE=1 \
    -v "$PWD/packages/dsh-integration/__tests__:$dest:ro" "$image" \
    --experimental-import-meta-resolve "$dest/runtime-$name.mjs" "$@"
}
probe appearance
probe appearance --disabled
probe model-capabilities
probe gateway-errors
probe hot-sync
probe hot-sync --retry
probe scoped-resources
probe resource-viewer
probe resource-viewer --disabled-appearance
probe plugin-market
probe plugin-market --author-projects
probe websocket-relay
probe subprocess
probe plugin-manager
probe plugin-manager --catalog >/dev/null
echo "PASS native DSH runtime probes"
