#!/bin/sh
set -eu
umask 077

# Commands below can print private paths or download URLs. Only forward our own diagnostics.
exec 3>&2 2>/dev/null
locale=${LC_ALL:-${LC_MESSAGES:-${LANG:-}}}
if [ -z "$locale" ] && [ "$(uname -s)" = Darwin ]; then
  locale=$(defaults read -g AppleLocale || true)
fi
if [ -z "${LC_ALL:-}${LC_MESSAGES:-}${LANG:-}" ]; then export LC_MESSAGES=${locale:-C}; fi
case "$locale" in [Ee][Nn]|[Ee][Nn][_.@-]*) english=1 ;; *) english=0 ;; esac
say() { if [ "$english" = 1 ]; then printf '%s' "$2"; else printf '%s' "$1"; fi; }
fail() { say "$1" "$2" >&3; printf '\n' >&3; exit 1; }
files_failed() { fail '无法安装启动器。请检查磁盘空间和目录权限。' 'Cannot install the launcher. Check disk space and directory permissions.'; }
# BEGIN COMMAND ARGUMENTS
single_line() { case "$1" in *'
'*) return 1 ;; esac; }
uuid() { single_line "$1" && printf '%s\n' "$1" | grep -Eq '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'; }
action=${1:-}
case "$action" in pair|resume|stop|status|toggle-autostart) shift ;; *) fail '启动器操作无效。' 'Invalid local workbench action.' ;; esac
platform= workbench= pairing= code=
while [ "$#" -gt 0 ]; do
  [ "$#" -ge 2 ] || fail '缺少启动器参数。' 'Missing local workbench argument.'
  case "$1" in
    --platform) platform=$2 ;;
    --workbench) workbench=$2 ;;
    --pairing) pairing=$2 ;;
    --code) code=$2 ;;
    *) fail '启动器参数无效。' 'Invalid local workbench argument.' ;;
  esac
  shift 2
done
single_line "$platform" && printf '%s\n' "$platform" | grep -Eq '^https?://[a-z0-9.-]+(:[0-9]{1,5})?$' || fail '平台地址无效。' 'Invalid platform origin.'
uuid "$workbench" || fail '工作台 ID 无效。' 'Invalid workbench id.'
if [ "$action" = pair ]; then
  uuid "$pairing" || fail '配对 ID 无效。' 'Invalid pairing id.'
  single_line "$code" && printf '%s\n' "$code" | grep -Eq '^[A-Za-z0-9_-]{43}$' || fail '配对码无效。' 'Invalid pairing code.'
  printf '%s [%s]: ' "$(say '项目目录' 'Project directory')" "$PWD" >/dev/tty || fail '请打开终端选择工作台项目目录。' 'Open a terminal to choose the workbench project directory.'
  IFS= read -r project </dev/tty || fail '已取消选择项目。' 'Project selection canceled.'
  project=${project:-"$PWD"}
  [ -d "$project" ] || fail '项目目录不存在。' 'The project directory does not exist.'
  export MOTHERSHIP_BOOTSTRAP_PROJECT="$project"
fi
# END COMMAND ARGUMENTS
case "$(uname -s)" in
  Darwin) os=macos; root="$HOME/Library/Application Support/Mothership/LocalWorkbenches" ;;
  Linux) os=linux; root="${XDG_DATA_HOME:-$HOME/.local/share}/mothership/local-workbenches" ;;
  *) fail '此脚本仅支持 macOS 和 Linux。' 'This workbench release supports macOS and Linux with this script.' ;;
esac
if [ -n "${MOTHERSHIP_LOCAL_WORKBENCH_ROOT:-}" ]; then
  case "$MOTHERSHIP_LOCAL_WORKBENCH_ROOT" in /*) root=$MOTHERSHIP_LOCAL_WORKBENCH_ROOT ;; *) fail '数据目录必须使用绝对路径。' 'The data root must be an absolute path.' ;; esac
fi
case "$(uname -m)" in arm64|aarch64) arch=arm64 ;; x86_64|amd64) arch=x64 ;; *) fail '不支持此处理器架构。' 'Unsupported CPU architecture.' ;; esac

version=@NODE_VERSION@
mkdir -p "$root" || files_failed
run_node= npm=
if command -v node >/dev/null 2>&1 && [ "$(node -p 'process.version' 2>/dev/null)" = "v$version" ]; then
  run_node=$(node -p 'require("node:fs").realpathSync(process.execPath)') || files_failed
  npm="$(dirname "$run_node")/../lib/node_modules/npm/bin/npm-cli.js"
  [ -f "$npm" ] || run_node=
fi
if [ -z "$run_node" ]; then
  case "$os-$arch" in
@NODE_TARGETS@
    *) fail '没有适用于此设备的 Node.js 安装包。' 'No Node.js archive is available for this computer.' ;;
  esac
  runtime="$root/runtime/$os-$arch"
  installed="$runtime/$version"
  run_node="$installed/bin/node"
  npm="$installed/lib/node_modules/npm/bin/npm-cli.js"
  mkdir -p "$runtime" || files_failed
  if [ ! -x "$run_node" ] || [ ! -f "$npm" ]; then
    # Stage on the destination filesystem, so even an interrupted install leaves no ownership lock.
    stage=$(mktemp -d "$runtime/.node-install.XXXXXX") || files_failed
    trap 'rm -rf "$stage"' EXIT
    trap 'exit 1' INT HUP TERM
    printf '%s\n' "$(say '正在安装经校验的专用 Node.js 运行环境…' 'Installing a verified private Node.js runtime...')" >&3
    archive="$stage/node.tar.gz"
    curl -fsS --proto '=https' --tlsv1.2 --max-time 180 --max-filesize "$bytes" "$url" -o "$archive" ||
      fail '无法下载 Node.js。请检查网络和 curl。' 'Could not download Node.js. Check your network and curl.'
    [ "$(wc -c < "$archive" | tr -d '[:space:]')" = "$bytes" ] || fail 'Node.js 下载大小不符。' 'Node.js download size mismatch.'
    if command -v shasum >/dev/null 2>&1; then
      got=$(shasum -a 256 "$archive") || got=
    else
      got=$(sha256sum "$archive") || got=
    fi
    [ -n "$got" ] || fail '无法校验 Node.js，请安装 SHA-256 校验工具。' 'Install a SHA-256 utility to verify Node.js.'
    [ "${got%% *}" = "$hash" ] || fail 'Node.js 下载摘要不符。' 'Node.js download hash mismatch.'
    mkdir "$stage/package" || files_failed
    tar -xzf "$archive" --strip-components 1 -C "$stage/package" || fail '无法解压 Node.js，请检查 tar 和磁盘空间。' 'Cannot extract Node.js. Check tar and free disk space.'
    node_candidate="$stage/package/bin/node"
    [ "$("$node_candidate" -p 'process.version')" = "v$version" ] || fail 'Node.js 启动失败。' 'Node.js did not start.'
    [ -f "$stage/package/lib/node_modules/npm/bin/npm-cli.js" ] || fail 'Node.js 安装包缺少 npm。' 'The Node.js archive is missing npm.'
    # The verified candidate can perform a real rename. Shell mv could move into a concurrent winner.
    if ! "$node_candidate" -e 'require("node:fs").renameSync(process.argv[1], process.argv[2])' -- \
        "$stage/package" "$installed" 2>/dev/null; then
      [ -x "$run_node" ] && [ -f "$npm" ] || fail '无法保存专用 Node.js 运行环境。' 'Could not publish the private Node.js runtime.'
    fi
    rm -rf "$stage" || files_failed
    trap - EXIT INT HUP TERM
  fi
fi
PATH="$(dirname "$run_node"):$PATH"
export PATH
# START COMMAND
installer="import('data:text/javascript;base64,@INSTALLER_BASE64@').then(m=>m.bootstrap())"

[ -x "$run_node" ] || fail '无法启动 Node.js。' 'Cannot start Node.js.'
printf '%s\n' "$code" | "$run_node" --input-type=module --eval "$installer" -- "$root" "$npm" "$platform" "$action" "$workbench" "$pairing" 2>&3 3>&-
