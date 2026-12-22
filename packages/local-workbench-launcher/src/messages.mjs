// Fixed launcher only. A downloaded runtime must work with an older supervisor and file allowlist.
export function terminalLanguage(env = process.env) {
  const locale = env.LC_ALL || env.LC_MESSAGES || env.LANG ||
    (process.platform === "linux" ? "" : Intl.DateTimeFormat().resolvedOptions().locale);
  return /^en(?:$|[-_.@])/i.test(locale) ? "en" : "zh";
}

// Each entry is a complete message. Device input never supplies interpolation options or text.
export const messages = {
  HANDOFF_TITLE: ["进入本地工作台", "Open local workspace"],
  HANDOFF_CONNECTING: ["正在连接工作台…", "Connecting to workspace…"],
  HANDOFF_REQUIRED: ["无法通过此链接登录。请在 Mothership 的「我的工作台」中点击「在本机打开」。", "You can’t sign in with this link. Go to My workspace in Mothership and select Open locally."],
  HANDOFF_INVALID: ["打开链接无效。请从 Mothership 重新打开工作台。", "Invalid link. Reopen the workspace from Mothership."],
  HANDOFF_AUTH: ["无法验证本次访问。请在 Mothership 核对登录状态后重新打开。", "Could not verify access. Check your sign-in status in Mothership and reopen the workspace."],
  HANDOFF_DENIED: ["无法访问此工作台。请在 Mothership 核对账号和访问权限。", "Access denied. Check your account and workspace permissions in Mothership."],
  HANDOFF_UNAVAILABLE: ["本地工作台暂不可用。请检查本机连接和 DSH 状态后重新打开。", "Local workspace unavailable. Check the device connection and DSH status before reopening."],
  HANDOFF_FAILED: ["无法连接本地工作台，请返回 Mothership 重试。", "Could not connect to the local workspace. Try again from Mothership."],
  STREAM_UNAVAILABLE: ["暂时无法确认工作台权限，请在平台连接恢复后重试。", "Workspace access could not be verified. Retry when the platform connection is restored."],

  ACTION: ["不支持的启动器操作。请使用控制台提供的命令。", "Unsupported launcher action. Use the command from the console."],
  ARGUMENTS: ["启动器参数无效。请重新复制完整命令。", "Invalid launcher arguments. Copy the complete command again."],
  ROOT: ["本机工作台数据目录必须使用绝对路径。", "Use an absolute path for the local workspace data directory."],
  PLATFORM: ["平台地址无效。请使用控制台提供的完整命令。", "Invalid platform address. Use the complete command from the console."],
  WORKBENCH: ["工作台 ID 无效。请重新复制命令。", "Invalid workspace ID. Copy the command again."],
  PAIR_CODE: ["配对码无效。请重新复制配对命令。", "Invalid pairing code. Copy the pairing command again."],
  PAIR_ARGS: ["配对参数无效。请重新生成配对命令。", "Invalid pairing parameters. Generate a new pairing command."],
  PAIR_BUSY: ["该工作台正在配对，请稍后重试。", "Pairing is already in progress for this workspace. Try again later."],
  PAIR_PENDING: ["尚未完成配对，请使用工作台发出的配对命令。", "Pairing is incomplete. Run the pairing command from the workspace."],
  PAIR_RECORD: ["本机待配对记录无效，请重新生成配对命令。", "Invalid pending pairing record. Generate a new pairing command."],
  PROJECT: ["无法使用项目目录。请选择已有且可访问的文件夹。", "Project directory unavailable. Choose an existing, accessible folder."],
  BINDING: ["找不到有效的本机绑定。请在原工作台卡片上重新绑定。", "No valid local binding found. Rebind this device from the original workspace card."],
  BINDING_INVALID: ["平台返回的绑定无效。请在原电脑执行恢复命令。", "Invalid binding response. Run the resume command on the original computer."],
  REVOKED: ["平台已撤销此绑定。请在原工作台卡片上核对权限和绑定。", "This binding was revoked. Check access and binding on the original workspace card."],
  UNCONFIRMED: ["绑定已保留。未能确认工作台在线，请在原电脑再次执行恢复命令。", "Binding saved. Could not confirm the workspace is online. Run resume again on the original computer."],
  CONNECTED: ["已连接，可以关闭终端。", "Connected. You can close this terminal."],
  READY: ["在线，DSH 已就绪。", "Online. DSH is ready."],
  CONNECTING: ["正在连接。", "Connecting."],
  STARTING: ["正在启动本机工作台，请保持窗口打开…", "Starting the local workspace. Please keep this window open…"],
  STARTUP_LOG: ["如仍无法启动，请将下面的日志文件发给管理员。", "If the workspace still won't start, send this log file to your administrator."],
  OFFLINE: ["工作台离线。", "Workspace offline."],
  WAITING: ["等待配对。", "Waiting for pairing."],
  NOT_INSTALLED: ["该工作台尚未安装。", "This workspace is not installed."],
  STOPPED: ["已停止所选工作台。", "Stopped the selected workspace."],
  ALREADY_OFFLINE: ["工作台已离线。", "Workspace already offline."],
  STOPPING: ["工作台仍在停止，请稍后重试。", "The workspace is still stopping. Try again shortly."],
  DSH_FAILED: ["本机工作台未能启动。", "The local workspace could not start."],
  NATIVE_READY_TIMEOUT: ["本机工作台启动超时（每次等待 60 秒），自动重试后仍未启动。", "The local workspace timed out after 60 seconds and the automatic retry also timed out."],
  NATIVE_PROCESS_EXITED: ["工作台程序在启动时提前退出。", "The workspace app exited during startup."],
  PREPARE_FAILED: ["无法准备工作台文件，请检查磁盘空间和目录权限。", "Could not prepare workspace files. Check disk space and folder permissions."],
  EXTENSIONS_FAILED: ["工作台扩展未能加载。", "Workspace extensions failed to load."],
  RESOURCE_SYNC_FAILED: ["工作台未能启动企业资源同步。", "The workspace could not start syncing company resources."],
  CHECK_AND_START: ["无需重新配对。请在「我的工作台」找到本机，点击「重新检查并启动」。", "No need to pair again. Find this PC in My workspace and select Check and start."],
  RESTART_DSH: ["无需重新配对。请在「我的工作台」找到这台电脑，点击「重启 DSH」。", "No need to pair again. Find this computer in My workspace and select Restart DSH."],
  CONTROL_RETRY: ["控制连接中断，正在重试。请检查网络。", "Control connection lost. Retrying. Check your network."],
  TOKEN_RETRY: ["暂时无法更新运行凭据，正在重试。", "Could not refresh runtime credentials. Retrying."],
  DIRECT_UNAVAILABLE: ["本机直连不可用，请从控制台使用普通打开方式。", "Direct access is unavailable. Use the regular Open action in the console."],
  NETWORK: ["无法连接平台。请检查网络并在原电脑执行恢复命令。", "Could not reach the platform. Check your network and run resume on the original computer."],
  TIMEOUT: ["平台请求超时。请在原电脑执行恢复命令核对结果。", "Platform request timed out. Run resume on the original computer to check the result."],
  RESPONSE: ["平台响应无效。请核对平台地址和启动器版本。", "Invalid platform response. Check the platform address and launcher version."],
  CHALLENGE: ["设备验证请求无效或已过期。请校准系统时间后重试。", "Invalid or expired device challenge. Check your system clock and retry."],
  REQUEST: ["平台请求失败。请在控制台检查工作台状态后重试。", "Platform request failed. Check workspace status in the console and retry."],
  DENIED: ["平台拒绝了设备请求。请核对账号权限和设备绑定。", "Device request denied. Check account permissions and device binding."],
  REQUEST_ID: ["请求编号", "Request ID"],
  PERMISSIONS: ["无法访问本机工作台文件。请核对目录权限。", "Cannot access local workspace files. Check directory permissions."],
  DISK_FULL: ["本机磁盘空间不足。请释放空间后重试。", "Not enough disk space. Free up space and retry."],
  SELF_CHECK: ["启动器自检失败。请重新安装启动器。", "Launcher self-check failed. Reinstall the launcher."],
  FAILURE: ["本机启动器操作失败。请检查工作台状态后重试。", "Launcher operation failed. Check workspace status and retry."],

  PAIRING_EXPIRED: ["配对码已过期。请在控制台生成新命令。", "The pairing code expired. Generate a new command in the console."],
  PAIRING_SUPERSEDED: ["配对命令已被替换。请使用最新命令。", "This pairing command was replaced. Use the latest command."],
  PAIRING_CONSUMED: ["配对码已使用。请在原电脑执行恢复命令或重新绑定。", "The pairing code was already used. Run resume on the original computer or rebind."],
  GENERATION_CHANGED: ["工作台绑定已变更。请在控制台核对当前设备。", "The workspace binding changed. Check the current device in the console."],
  ACCESS_REVOKED: ["工作台访问权限已撤销。请联系管理员。", "Workspace access was revoked. Contact your administrator."],
  INVALID_PROOF: ["设备验证失败。请检查设备绑定和系统时间。", "Device verification failed. Check the device binding and system clock."],
  RATE_LIMITED: ["设备请求过于频繁，请稍后再试。", "Too many device requests. Try again later."],
  BUSY: ["平台暂时繁忙，请稍后重试。", "The platform is busy. Try again later."],
  NOT_FOUND: ["工作台不可用。请在控制台核对工作台。", "Workspace unavailable. Check the workspace in the console."],

  UPDATE_FAILED: ["最近一次运行包更新失败。请在控制台查看更新状态。", "The last runtime update failed. Check the update status in the console."],
  ROLLED_BACK: ["运行包更新失败，已回退到上一版本。", "Runtime update failed. The previous version was restored."],
  DOWNLOAD_FAILED: ["运行包下载失败。请检查网络后重试。", "Runtime download failed. Check your network and retry."],
  INTEGRITY_FAILED: ["运行包校验失败。请联系管理员核对发行物。", "Runtime verification failed. Ask your administrator to check the release."],
  START_FAILED: ["运行包启动失败。请检查工作台状态。", "Runtime startup failed. Check workspace status."],
  RELEASE_CHANGED: ["推荐运行包已变更。请刷新后重新确认更新。", "The recommended runtime changed. Refresh and confirm the update again."],
  INCOMPATIBLE_BASE: ["运行包与本机底座不兼容。请更新启动器。", "The runtime is incompatible with this installation. Update the launcher."],
  STOP_FAILED: ["运行包未能停止。请检查本机工作台进程。", "The runtime could not stop. Check local workspace processes."],
  ROLLBACK_FAILED: ["运行包回退失败。请在原电脑停止工作台后执行恢复命令。", "Runtime rollback failed. Stop the workspace and run resume on the original computer."],
  INTERRUPTED: ["上次更新已中断。请核对当前版本后重试。", "The previous update was interrupted. Check the current version before retrying."],
};

export function text(key, lang = terminalLanguage()) {
  const pair = Object.hasOwn(messages, key) ? messages[key] : messages.FAILURE;
  return pair[lang === "en" ? 1 : 0] ?? pair[0];
}
