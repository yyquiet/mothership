#!/bin/sh
set -eu
umask 077

fail() { printf '%s\n' "$*" >&2; exit 1; }
uuid() { printf '%s\n' "$1" | grep -Eq '^[[:xdigit:]]{8}(-[[:xdigit:]]{4}){3}-[[:xdigit:]]{12}$'; }
action=${1:-}
case "$action" in pair|resume|stop|status) shift ;; *) fail 'Invalid local workbench action.' ;; esac
platform= workbench= pairing= code=
while [ "$#" -gt 0 ]; do
  [ "$#" -ge 2 ] || fail 'Missing local workbench argument.'
  case "$1" in
    --platform) platform=$2 ;;
    --workbench) workbench=$2 ;;
    --pairing) pairing=$2 ;;
    --code) code=$2 ;;
    *) fail 'Invalid local workbench argument.' ;;
  esac
  shift 2
done
printf '%s\n' "$platform" | grep -Eq '^https?://[a-z0-9.-]+(:[0-9]{1,5})?$' || fail 'Invalid platform origin.'
uuid "$workbench" || fail 'Invalid workbench id.'
if [ "$action" = pair ]; then
  uuid "$pairing" || fail 'Invalid pairing id.'
  printf '%s\n' "$code" | grep -Eq '^[A-Za-z0-9_-]{43}$' || fail 'Invalid pairing code.'
  printf 'Project directory [%s]: ' "$PWD" >/dev/tty || fail 'Open a terminal to choose the workbench project directory.'
  IFS= read -r project </dev/tty || fail 'Project selection canceled.'
  project=${project:-"$PWD"}
  [ -d "$project" ] || fail 'The project directory does not exist.'
  export MOTHERSHIP_BOOTSTRAP_PROJECT="$project"
fi
case "$(uname -s)" in
  Darwin) os=macos; root="$HOME/Library/Application Support/Mothership/LocalWorkbenches" ;;
  Linux) os=linux; root="${XDG_DATA_HOME:-$HOME/.local/share}/mothership/local-workbenches" ;;
  *) fail 'This workbench release supports macOS and Linux with this script.' ;;
esac
if [ -n "${MOTHERSHIP_LOCAL_WORKBENCH_ROOT:-}" ]; then
  case "$MOTHERSHIP_LOCAL_WORKBENCH_ROOT" in /*) root=$MOTHERSHIP_LOCAL_WORKBENCH_ROOT ;; *) fail 'The data root must be an absolute path.' ;; esac
fi
case "$(uname -m)" in arm64|aarch64) arch=arm64 ;; x86_64|amd64) arch=x64 ;; *) fail 'Unsupported CPU architecture.' ;; esac

version=@NODE_VERSION@
mkdir -p "$root"
run_node= npm=
if command -v node >/dev/null 2>&1 && [ "$(node -p 'process.version' 2>/dev/null)" = "v$version" ]; then
  run_node=$(node -p 'require("node:fs").realpathSync(process.execPath)')
  npm="$(dirname "$run_node")/../lib/node_modules/npm/bin/npm-cli.js"
  [ -f "$npm" ] || run_node=
fi
if [ -z "$run_node" ]; then
  case "$os-$arch" in
@NODE_TARGETS@
    *) fail 'No Node.js archive is available for this computer.' ;;
  esac
  runtime="$root/runtime/$os-$arch"
  installed="$runtime/$version"
  run_node="$installed/bin/node"
  npm="$installed/lib/node_modules/npm/bin/npm-cli.js"
  mkdir -p "$runtime"
  if [ ! -x "$run_node" ] || [ ! -f "$npm" ]; then
    # Stage on the destination filesystem, so even an interrupted install leaves no ownership lock.
    stage=$(mktemp -d "$runtime/.node-install.XXXXXX")
    trap 'rm -rf "$stage"' EXIT
    trap 'exit 1' INT HUP TERM
    printf '%s\n' 'Installing a verified private Node.js runtime...'
    archive="$stage/node.tar.gz"
    curl -fsS --proto '=https' --tlsv1.2 --max-time 180 --max-filesize "$bytes" "$url" -o "$archive"
    [ "$(wc -c < "$archive" | tr -d '[:space:]')" = "$bytes" ] || fail 'Node.js download size mismatch.'
    if command -v shasum >/dev/null 2>&1; then got=$(shasum -a 256 "$archive"); else got=$(sha256sum "$archive"); fi
    [ "${got%% *}" = "$hash" ] || fail 'Node.js download hash mismatch.'
    mkdir "$stage/package"
    tar -xzf "$archive" --strip-components 1 -C "$stage/package"
    node_candidate="$stage/package/bin/node"
    [ "$("$node_candidate" -p 'process.version')" = "v$version" ] || fail 'Node.js did not start.'
    [ -f "$stage/package/lib/node_modules/npm/bin/npm-cli.js" ] || fail 'The Node.js archive is missing npm.'
    # The verified candidate can perform a real rename. Shell mv could move into a concurrent winner.
    if ! "$node_candidate" -e 'require("node:fs").renameSync(process.argv[1], process.argv[2])' -- \
        "$stage/package" "$installed" 2>/dev/null; then
      [ -x "$run_node" ] && [ -f "$npm" ] || fail 'Could not publish the private Node.js runtime.'
    fi
    rm -rf "$stage"
    trap - EXIT INT HUP TERM
  fi
fi
PATH="$(dirname "$run_node"):$PATH"
export PATH
installer="import('data:text/javascript;base64,@INSTALLER_BASE64@')"

printf '%s\n' "$code" | "$run_node" --input-type=module --eval "$installer" -- "$root" "$npm" "$platform" "$action" "$workbench" "$pairing"
