#!/bin/sh
# An older console leaves the token intact. Keep its existing locale selection.
case '@WORKBENCH_LANGUAGE@' in
  zh-CN) unset LC_ALL; export LC_MESSAGES=zh_CN.UTF-8 ;;
  en-US) unset LC_ALL; export LC_MESSAGES=en_US.UTF-8 ;;
esac
@RUNTIME@
# MS_INPUT=@WORKBENCH_PAYLOAD@
# MS_INSTALLER=@INSTALLER_BASE64@
loader="import('data:text/javascript;base64,@LOADER_BASE64@').then(m=>m.start())"
if ! "$run_node" --input-type=module --eval "$loader" -- "$root" "$npm" "$0" 2>&3 3>&-; then
  if [ -t 0 ]; then
    say '按回车键退出。' 'Press Enter to exit.' >&3
    IFS= read -r ignored || true
  fi
  exit 1
fi
