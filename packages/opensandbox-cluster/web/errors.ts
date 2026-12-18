import { type ClusterCode, failureFields, isClusterCode, type Reason } from "../error-contract";
import { ClusterApiError, type Failure, type LocalCode, LocalError } from "./api/errors";
import { language } from "./i18n";

type Key = ClusterCode | Reason | LocalCode | "NODE_AUTH" | "NODE_FAILURE" | "LEASE_SECONDS" | "NODE_STATUS";
export const messages = {
  UNAUTHORIZED: ["Cluster 密钥无效或已过期，请重新输入。", "The Cluster key is invalid or expired. Enter it again."],
  FORBIDDEN: ["此操作未获授权，请检查访问权限。", "Access denied. Check your permissions."],
  SERVICE_ONLY: ["此操作仅供服务调用，不能在浏览器中执行。", "Only service clients can perform this operation."],
  INVALID_REQUEST: ["请求无效，请检查参数。", "Invalid request. Check the supplied values."],
  REQUIRED_FIELD: ["请填写所有必填字段。", "Complete all required fields."],
  INVALID_BODY: ["请求内容无效，请检查 JSON 格式。", "Invalid request body. Check the JSON format."],
  INVALID_MODE: ["请选择数量模式或资源模式。", "Choose count or resource scheduling."],
  INVALID_TAGS: [
    "最多 32 个标签，每项限 64 个字符，不能为空或含控制字符。",
    "Use up to 32 nonempty tags of at most 64 characters each, with no control characters.",
  ],
  LEASE_CONFIG: [
    "默认租期至少 60 秒，最大租期不得小于默认租期。",
    "Set a default lease of at least 60 seconds and a maximum at least as long.",
  ],
  LEASE_INVALID: [
    "请提供至少 60 秒的整数租期，并检查池的租期配置。",
    "Enter a whole number of seconds (at least 60) and check the pool lease settings.",
  ],
  LEASE_LIMIT: ["租期超过池的上限，请缩短租期。", "Shorten the lease to fit the pool limit."],
  LEASE_SECONDS: ["租期不能超过 {{limit}} 秒，请缩短租期。", "Shorten the lease to at most {{limit}} seconds."],
  POOL_INACTIVE: ["池已停用，请启用或选择其他池。", "Enable this pool or choose an active pool."],
  POOL_MISSING: ["资源池不存在，请刷新并重新选择。", "Pool not found. Refresh and select a pool."],
  SERVER_MISSING: ["节点不存在，请刷新并重新选择。", "Node not found. Refresh and select a node."],
  ALLOCATION_MISSING: ["未找到绑定，请刷新沙盒列表。", "Binding not found. Refresh the sandbox list."],
  ADDRESS_REQUIRED: ["直连节点需要填写节点地址。", "A direct node requires a node URL."],
  WORKSPACE_ROOT: [
    "请使用绝对目录，不能使用根目录或上级路径。",
    "Use an absolute directory without root or parent traversal.",
  ],
  COUNT_LIMIT: [
    "请输入整数数量上限，新建节点至少为 1，已有节点最低为 0。",
    "Use a whole sandbox limit of at least 1 for a new node or 0 for an existing node.",
  ],
  RESOURCE_LIMIT: [
    "CPU、内存和磁盘容量须为正数，GPU 数量须为非负整数。",
    "CPU, memory and disk must be positive. GPU count must be a nonnegative integer.",
  ],
  TUNNEL_UNAVAILABLE: [
    "隧道配置不可用，请检查节点与隧道服务。",
    "Tunnel configuration unavailable. Check the node and tunnel service.",
  ],
  TUNNEL_CREDENTIAL: ["未找到隧道凭据，请先配置隧道。", "Tunnel credential not found. Configure the tunnel first."],
  TUNNEL_ONLINE: ["请先停止直连节点，再切换至隧道。", "Stop the direct node before switching to a tunnel."],
  TUNNEL_REQUIRED: [
    "请通过隧道配置接口切换连接方式。",
    "Switch the connection using the tunnel configuration endpoint.",
  ],
  SERVER_ID: [
    "节点 ID 须以英文字母或数字开头，限 128 个字符，仅可包含字母、数字、点、下划线和短横线。",
    "Use up to 128 letters, digits, dots, underscores or hyphens. Start the node ID with a letter or digit.",
  ],
  INVALID_ETAG: ["绑定版本无效，请刷新后核对绑定。", "Invalid binding version. Refresh and verify the binding."],
  INVALID_VOLUME: [
    "挂载无效，请核对工作目录相对路径和容器内绝对路径。",
    "Check the workspace-relative source and the absolute container mount path.",
  ],
  MANAGED_ONLY: ["需要受管沙盒绑定，请核对沙盒 ID。", "A managed binding is required. Check the sandbox ID."],
  ID_IN_USE: ["此 ID 已被使用，请更换 ID。", "This ID is in use. Choose another ID."],
  CONFLICT: ["资源状态冲突，请刷新后核对。", "Resource conflict. Refresh and check the current state."],
  POOL_IN_USE: ["请先清理池内的沙盒绑定和节点。", "Remove sandbox bindings and nodes from the pool first."],
  SERVER_IN_USE: ["节点仍有关联的沙盒，请先清理绑定。", "Remove sandbox bindings from the node first."],
  BELOW_RESERVATIONS: [
    "容量不能低于已分配量，请先释放占用。",
    "Free existing reservations before reducing capacity below current usage.",
  ],
  NOT_FOUND: ["未找到资源，请刷新列表。", "Resource not found. Refresh the list."],
  NO_CAPACITY: [
    "没有可用容量，请检查节点健康和剩余配额。",
    "No capacity available. Check node health and free capacity.",
  ],
  OTHER_POOL: ["此沙盒 ID 已绑定其他池，请核对原绑定。", "This sandbox ID belongs to another pool. Check its binding."],
  RESOURCE_POOL: ["资源池需使用 v2 受管创建接口。", "Use v2 managed creation for a resource pool."],
  NO_SLOT: ["无可用名额，请检查节点健康或释放沙盒。", "No free slots. Check node health or release sandboxes."],
  NO_RESOURCES: [
    "没有单个可用节点能满足配额，请检查节点健康和各项剩余容量。",
    "No eligible node can meet the entire request. Check health and free capacity on each node.",
  ],
  ALLOCATION_EXISTS: [
    "沙盒已有绑定，请先核对列表，避免重复创建。",
    "This sandbox already has a binding. Check the list before creating another.",
  ],
  ALLOCATION_CHANGED: [
    "绑定已变更或已尝试创建，请刷新核对，勿重复提交。",
    "The binding changed or creation was already attempted. Refresh and verify before submitting again.",
  ],
  ALLOCATION_RELEASED: ["绑定已释放，请刷新沙盒列表。", "The binding was released. Refresh the sandbox list."],
  ALLOCATION_INACTIVE: [
    "绑定尚未就绪，请稍后刷新查看状态。",
    "The binding is not active. Refresh later to check its state.",
  ],
  IDEMPOTENCY_CONFLICT: [
    "同一沙盒 ID 的参数不一致，请先核对原请求。",
    "The sandbox ID was used with different parameters. Check the original request.",
  ],
  RECEIPT_MISMATCH: [
    "回执与已释放记录不匹配，未清理历史。请核对绑定。",
    "The receipt does not match the released binding. Verify the binding. History was kept.",
  ],
  LEASE_EXPIRED: ["租期已到期，请核对回收状态。", "The lease expired. Check reclamation status."],
  CREATE_FAILED: [
    "创建失败，请核对镜像、启动命令和节点资源。",
    "Creation failed. Check the image, startup command and node resources.",
  ],
  IMAGE_PULL: [
    "镜像拉取失败，请检查镜像名称和仓库访问权限。",
    "Image pull failed. Check the image name and registry access.",
  ],
  START_FAILED: [
    "容器启动失败，请核对启动命令和节点资源。",
    "Container startup failed. Check the startup command and node resources.",
  ],
  NODE_REQUEST_FAILED: [
    "节点请求失败，请检查节点连接和凭据。",
    "Node request failed. Check connectivity and credentials.",
  ],
  NODE_STATUS: ["节点返回 HTTP {{upstreamStatus}}。", "The node returned HTTP {{upstreamStatus}}."],
  INVALID_NODE_RESPONSE: [
    "节点返回的数据无效，请核对节点版本及沙盒身份。",
    "Invalid node response. Check the node version and sandbox identity.",
  ],
  SERVER_DISCONNECTED: [
    "节点不可达，请检查直连地址或隧道连接。",
    "Node unreachable. Check the direct URL or tunnel connection.",
  ],
  SERVER_UNHEALTHY: ["节点不健康，请执行健康检查。", "The node is unhealthy. Run a health check."],
  DESTRUCTION_UNCONFIRMED: [
    "尚未确认销毁，请刷新核对节点状态。",
    "Destruction is unconfirmed. Refresh and check the node.",
  ],
  SANDBOX_BOUND: [
    "此沙盒已绑定，无法从对账页销毁。请刷新列表。",
    "The sandbox is now bound. Refresh the inventory before deleting.",
  ],
  PROXY_ERROR: [
    "代理请求失败，请检查节点连接及沙盒状态。",
    "Proxy request failed. Check node connectivity and sandbox state.",
  ],
  PROXY_TIMEOUT: ["代理请求超时，请核对节点上的操作结果。", "Proxy request timed out. Check the outcome on the node."],
  PROXY_FORBIDDEN: [
    "此代理路径或操作不允许，请核对绑定和管理接口。",
    "Proxy access denied. Check the binding and management endpoint.",
  ],
  PRECONDITION_FAILED: [
    "节点配置已变更，请重新获取配置版本。",
    "Node configuration changed. Fetch the current version.",
  ],
  INTERNAL_ERROR: ["Cluster 服务内部错误，请联系运维人员。", "Internal Cluster error. Contact the operator."],
  WS_UPGRADE_REQUIRED: ["需要 WebSocket 升级请求。", "A WebSocket upgrade is required."],
  WS_CAPACITY: ["WebSocket 连接数已达上限，请稍后再连接。", "WebSocket capacity reached. Reconnect later."],
  WS_HANDSHAKE_FAILED: [
    "WebSocket 握手失败，请检查节点和端口。",
    "WebSocket handshake failed. Check the node and port.",
  ],
  NETWORK: ["网络连接中断，请先核对操作结果。", "Connection lost. Verify the outcome before retrying."],
  TIMEOUT: ["请求超时，请先核对操作结果。", "Request timed out. Verify the outcome before retrying."],
  CANCELLED: ["请求已取消，请核对操作结果。", "Request cancelled. Check the outcome."],
  INVALID_RESPONSE: ["响应格式无效，请检查服务版本。", "Invalid response. Check the service version."],
  RECONCILIATION_FAILED: [
    "节点对账未完成，系统将继续核对。请稍后刷新。",
    "Node reconciliation is incomplete. Cluster will keep checking. Refresh later.",
  ],
  CREATE_UNKNOWN: [
    "创建结果尚未确认，请关闭表单并核对沙盒列表及节点对账，勿重复创建。",
    "Creation is unconfirmed. Close this form and check the sandbox list and node inventory. Do not submit again.",
  ],
  INVALID_COMMAND: ["启动命令须为 JSON 字符串数组。", "Enter the startup command as a JSON array of strings."],
  INVALID_ENV: [
    "环境变量须为 JSON 字符串键值对象。",
    "Enter environment variables as a JSON object with string values.",
  ],
  SELECT_POOL: ["请选择资源池。", "Select a pool."],
  PROVIDER_REQUIRED: ["请先核对节点上的真实沙盒 ID。", "Verify the native sandbox ID on the node first."],
  SESSION_EXPIRED: ["登录已过期，请重新输入密钥。", "Session expired. Enter the key again."],
  HEALTH_FAILED: [
    "健康检查失败，请检查节点地址、连接和凭据。",
    "Health check failed. Check the node URL, connection and credentials.",
  ],
  DOWNLOAD_FAILED: [
    "下载失败，请检查服务中的文件后重试。",
    "Download failed. Check the files on the server and try again.",
  ],
  STATUS_MISSING: ["节点未返回运行状态，请稍后刷新。", "No runtime state returned. Refresh later."],
  REQUEST_FAILED: ["请求失败，请核对操作结果。", "Request failed. Check the outcome."],
  NODE_AUTH: ["节点拒绝认证，请检查节点凭据。", "Node authentication failed. Check the node credentials."],
  NODE_FAILURE: ["节点操作失败，请核对节点状态。", "Node operation failed. Check the node state."],
} satisfies Record<Key, [string, string]>;

function text(key: Key) {
  return messages[key][language() === "en-US" ? 1 : 0];
}
export function describe(error: Failure) {
  if (error instanceof LocalError) return text(error.code);
  if (error.native) {
    if (error.status === 401 || error.status === 403) return text("NODE_AUTH");
    return text(error.params?.reason ?? "NODE_FAILURE");
  }
  if (error.status === 500) return text("INTERNAL_ERROR");
  if (error.status === 404 && !error.params?.reason) return text("NOT_FOUND");
  if (error.status === 401) return text("UNAUTHORIZED");
  if (error.status === 403) return text(error.params?.reason === "SERVICE_ONLY" ? "SERVICE_ONLY" : "FORBIDDEN");
  const code = error.code;
  if (isClusterCode(code)) {
    const { reason, limit, upstreamStatus } = error.params ?? {};
    if (reason === "LEASE_LIMIT" && limit !== undefined)
      return text("LEASE_SECONDS").replace("{{limit}}", limit.toLocaleString(language()));
    const summary = text(reason ?? code);
    return upstreamStatus === undefined
      ? summary
      : summary + " " + text("NODE_STATUS").replace("{{upstreamStatus}}", String(upstreamStatus));
  }

  if (error.status === 408 || error.status === 504) return text("TIMEOUT");
  return text("REQUEST_FAILED");
}

export function diagnostic(error: Failure) {
  if (!(error instanceof ClusterApiError)) return error.requestId;
  const original =
    error.message !== `HTTP ${error.status}` && error.status !== 500 && !error.native ? error.message : undefined;
  return [
    `HTTP ${error.status}`,
    error.status === 500 && !error.native ? undefined : error.code,
    original,
    error.requestId,
  ]
    .filter(Boolean)
    .join(" · ");
}

export function serverFailure(server: { healthStatus: unknown; lastErrorCode?: unknown }) {
  if (server.lastErrorCode === "SERVER_DISCONNECTED") return new LocalError("SERVER_DISCONNECTED");
  if (server.healthStatus === "unhealthy") return new LocalError("HEALTH_FAILED");
}
export function bindingMessage(item: { state: string; failure_code?: unknown }) {
  const { failure_code } = failureFields(item.state, item.failure_code === "RECONCILIATION_FAILED");
  return failure_code ? text(failure_code) : undefined;
}
