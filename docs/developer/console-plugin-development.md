# 开发 Mothership 控制台扩展

如果开发独立明暗色板、字体、尺寸、插画、图标或工作台舷窗，直接按[主题扩展规范](theme-extension.md)复制无 SDK 依赖的静态示例。`appearance` 用于部署品牌，不与 `theme` 同包。

## 从源码到上传

在主仓根目录使用与部署配套的 Bun 和锁文件。包名 `@mothership/console-sdk` 仅供工作区引用，类型、构建器与宿主共同维护，不单独发布 SDK 或 CLI。不要在构建机导入不可信的声明文件。

```sh
bun install --frozen-lockfile
bun run extension:pack examples/console-extensions/navigation /tmp/navigation.zip
```

在「管理 → 控制台扩展 → 扩展管理 → 企业扩展」手动上传，核对 SHA-256、宿主契约、入口、用途、权限和接口。取消不写入；确认信任后按提示重启控制台，打开「工作 → 常用工具 → 快捷操作」。这是全部署变更，不是个人预览。修改后递增版本，重新构建上传，无需共享服务器目录或源码监听。旧包见[迁移与回退](../operations/console-extensions.md#从格式-1-迁移)。

## 声明与校验

每个目录以 `extension.ts` 默认导出声明。最小纯声明包不需要代码入口：

```ts
import { defineExtension } from "@mothership/console-sdk";
export default defineExtension({
  key: "acme-brand", name: "企业品牌", version: "1.0.0", host: "^2",
  contributes: { appearance: { name: "青屿协作", preset: "ocean" } },
});
```

- `key` 是安装标识对应的稳定包键，`version` 是包版本。说明、作者和变更记录用 `description`、`author`、`changelog`。声明键用小写字母开头，允许小写字母、数字和短横线，最长 64 字符。换包键会产生不同安装 ID。
- `host` 是宿主契约的 SemVer 范围。主题包和使用 [MCP 整空间只读](#mcp-资源的只读文件)的包须包含 `2.2.0`。其他包可以匹配 `2.1.0`，包括使用 `transfers: true` 的操作。未使用上述能力的包（含旧品牌包）还可以匹配 `2.0.0`。
- `entry.server`、`entry.web` 是相对源码路径。`contributes` 收纳页面、操作、任务、分组、挂载项、品牌、目录、策略和资源；不再重复列举扩展点。构建生成格式 2 的 `manifest.json` 和 `contracts.json`，按需加入独立 ESM `server.mjs`、`web.mjs`。宿主通过 `entry.server` 识别服务端入口，统一在独立 Worker 中执行。禁止外部导入、远程脚本和自带 React。确定性无压缩 ZIP 上限 64 MiB（含头），不要手工重压。宿主不执行入口即可复核声明、契约、导出、权限目录、资源和品牌。
- 用工作区导出的 `z` 写 `z.strictObject` 输入、输出。支持嵌套严格对象、数组、字符串、布尔、数字、整数、字符串枚举、可选字段、可空值、长度和包含端点的数值限制。禁止转换、非严格对象、自定义校验和异步校验。用 `Handlers<typeof extension>` 与 `WebHost<typeof extension>` 约束服务端处理器和前端调用；用 `import type` 引用声明。操作、流式数据块都按同一份接口检查。错误码 `EXTENSION_CONTRACT_INVALID` 或 `EXTENSION_CONFIG_INVALID` 的 `details.params.location` 只返回声明区段、文件或已声明的字段路径，不含输入值。
- `features` 按键声明名称、`requires` 与 `optional`，只允许直接引用已声明的 `models.answer`、`storage.docs`、`scheduler`、`services.audit` 等能力。不能重复或引用其他功能。入口用 `feature` 关联功能。将可选服务列为某功能的 `requires` 时，服务不可用只限制该功能。声明不是授权。
- `locales` 以语言代码分组，使用 `name`、`description`、`pages.键`、`groups.键`、`slots.键`、`config.键` 等词条。页面组件内调用 `const text = useText()`，用 `text("help", "帮助")` 取得当前语言、zh-CN 或默认文案。不要单独保存语言或按语言重建组件。

### 功能和能力范围

纯展示页面不必声明功能。使用受控能力时，用 `feature` 将操作、任务或服务提供方关联到对应功能。以下为声明片段，假定已声明模型用途 `answer` 和调度用途：

```ts
features: {
  browse: { name: "文档浏览" },
  ask: { name: "问答", requires: ["models.answer"] },
  search: { name: "搜索", optional: ["models.answer"] },
  daily: { name: "日报", requires: ["models.answer", "scheduler"] },
}
```

未授权时浏览可用、搜索降级、问答和日报受限。多个功能使用同一能力时分别声明。每个模型用途和消费服务必须关联到能使用它的入口。只有声明流式模型用途的功能可调用模型流。任务必须关联含 `scheduler` 的功能。操作和任务指定的文件空间也要列入该功能的依赖。

功能状态不是执行保证。服务已绑定且运行正常，不代表其内部依赖全部可用。操作和任务开始时只检查本地模型授权及预算配置，不预扣额度。实际请求仍可能因余额耗尽或下游拒绝而失败。依赖模型结果的写入应在调用成功后执行；可选能力失败时由处理器提供降级路径。

资源工具默认只接收资源定义、输入和取消信号。MCP 工具可另行声明[只读文件](#扩展文件存储)。关联功能可用于判断服务是否可用，但不会给资源处理器提供服务代理。每个消费服务必须另有非流式操作、任务或服务提供方关联；只在资源上引用会被打包和加载检查拒绝。服务调用最多经过 8 跳，同一安装不能出现在同一调用链的不同位置。

页面在组件内调用 `useFeature("ask")`，读取 `status`（`available`、`degraded`、`blocked`、`unconfirmed`）。`unconfirmed` 表示未能及时确认状态，不等于停用或已授权；保留入口，可由用户主动尝试。已查明的依赖受限或降级优先显示。只对账号可访问的页面、挂载点和操作返回状态；未暴露的功能按受限处理。`api.canCall(key)` 还检查操作权限。整页受限由宿主提示；局部功能由插件按状态禁用或提供降级路径。目录每分钟、窗口重新聚焦及调用失败时刷新，不自动重放请求。前端判断不能替代服务端授权。

## 错误与兼容

控制台宿主遵循[业务错误码与公开参数](development.md#business-errors)及[失败展示](ui-guidelines.md#failure-display)。扩展按操作声明返回自有数据，业务失败保留可判定的状态、稳定原因和允许公开的参数。扩展页面自行提供相应的语言资源。禁止回显异常、资源凭据和上游原始响应，禁止按提示文本决定鉴权或重试。不要用宿主账号错误码表示扩展的上游认证失败。旧包缺少新增字段时应能继续查看安全说明。已开始的流按原有事件结束，切换语言不重新提交。

打包命令失败时在标准错误输出稳定的 SDK 错误码和固定的安全英文建议。检查清单、入口与权限时使用标识和字段结构，保留原有退出码及成功输出。验证旧包、停用重启、代次变化、卸载清理失败与重装。

## 稳定键、入口与信任

- `activate({installationId})` 只登记服务端处理器，返回 `{handlers,resources,schedules,services,dispose}` 中需要的部分。名称与声明一一对应。初始化不要写业务数据。停用会取消请求与任务，处理器退出后调用可选的 `dispose()` 关闭外部连接，共用 5 秒退出期限。强制退出或崩溃时不保证执行，宿主重试清理不会重放 `dispose()`。无需手动登记平台资源。异步初始化和普通操作限时 10 秒，声明 models 的非流式 POST 操作限时 60 秒，流式操作另计，调用外部服务要传递 signal，限制目标与返回体。请求超时取消当前调用。若处理器未在取消后 5 秒内退出，或同步死循环导致心跳失联，宿主会终止该安装的整个扩展进程，不会重放请求。
- 每个带服务端入口的安装使用独立 Bun 子进程，不继承宿主部署环境变量，但仍有操作系统账号的文件和网络访问能力。页面具有登录用户的同源访问能力。SDK 提供调用约定，不能隔离恶意包。禁止在清单、浏览器、工具参数、日志或成员沙盒中放密钥。敏感字段通过管理操作写入。先在独立测试实例审查代码和依赖。

每个安装最多同时执行 32 个服务端调用、16 个向宿主发起的能力请求。每次调用最多同时打开 4 个模型流。超限会拒绝新请求（普通 HTTP 操作返回 429），不排队。按需控制并发，退出流时归还迭代器。

服务端 `config.read()` 和 `secrets.get(key)` 都是异步调用。使用 `const { values } = await config.read()` 和 `const token = await secrets.get("token")`。每次读取都由宿主复核权限；一次操作或任务的配置和密钥取自同一作用域的同一修订。即使中途更新，当前调用仍读原快照，新调用才读取新修订。写入仍须通过数据库修订检查。返回结果前等待所有业务操作完成，不在处理器外保留代理。流按消费速度推进。不要依赖 `console` 文本传递业务数据：宿主仅记录日志级别、调用标识和耗时，不接收原始参数或异常栈。

## 服务契约与调用

参照 [提供方](../../examples/console-extensions/greeting/extension.ts) 和 [消费方](../../examples/console-extensions/greeting-client/extension.ts)，分别打包上传。示例不创建菜单：`preview` 操作调用 `services.greeting.render(input, { timeoutMs: 2000 })`，再由提供方通过 SDK 的 `sessionContract` 读取当前用户 ID。服务端入口使用 `Activate<typeof extension>`，在 `activate` 的返回对象中以 `services.别名.方法` 实现服务。不要在初始化时取代理或跨请求缓存它。

- 共享源码定义 `contract` 和 `methods`，方法用严格对象声明 `input` 和 `output`。两端各自打包，宿主对比每个申请方法的签名，不加载第三方校验代码。提供方 `services.provides` 声明精确 SemVer；同一包可同时提供不同主版本，同一主版本只允许一次。实现其他命名空间要标记 `implements: true`。`mothership.*` 仅允许平台明确开放的替换。
- `services.consumes` 声明版本范围及方法白名单，别名不能与本包提供的方法组同名。本安装提供的服务不参与自身依赖的候选选择；包内复用直接调用本地函数。`optional: true` 时代理可能不存在。多实现由管理员选择；切换不改变消费方源码。方法只返回一次 JSON 对象，不能返回流。最多嵌套 8 层，子调用只能缩短剩余期限，取消向下传递，不自动重试。
- 服务组用 `access` 和 `requires` 约束用户权限，不同权限的方法拆组。后台方法另列入 `background`，不得要求组织身份或用户权限，且需管理员逐个授予。`actor.kind` 为 `user` 或 `service`，后者仅代表任务安装实例，不冒用手动触发者。只按宿主传入的身份选取数据；扩展自有数据的资源归属由实现验证。服务处理器不获得发起方的配置、文件、模型或密钥。
- 将最低 `access`、`requires` 和允许后台调用的方法 `background` 写进双方共用的契约，禁止后台调用时写 `background: []`。替换实现不能放宽共享契约、契约所有者和已生效绑定的限制。平台与组织权限不能互换。替换平台服务时，宿主仍在调用和结果交付前执行原模块的资源授权。
- 普通 HTTP 操作交付前重新检查成功调用涉及的权限和内置资源 ACL，包括嵌套调用和原模块授权。每项 ACL 以该项复核时的授权为准，撤权不会追溯取消已通过该项交付复核的结果。授权函数必须只读、可重复执行，不修改入参。
- 每次操作最多派发 256 次服务调用，授权入参按 JSON 的 UTF-8 字节累计最多 4 MiB，含并发和嵌套调用。已派发后失败也计入额度，未取得调用槽不计入。超限在派发前拒绝（`EXTENSION_SERVICE_RECHECK_LIMIT`，HTTP 422）。
- 只有静态确定的必选依赖才保证有代理。动态依赖数组或不确定的功能选择须先判空。流式操作没有跨插件 RPC 能力，仍可使用已声明且获授权的模型和文件能力。定时任务不使用 HTTP 交付额度。
- 动态方法表与后台名单可能重叠时，先检查 `actor.kind`，并按方法判断 `services.notice?.send`。只检查 `services.notice` 不够：管理员可能只授权了同组的其他方法。当前绑定授权后，新任务立即获得对应方法。撤权后旧代理不能再调用该方法，重新授权也不会恢复旧代理。处理器应处理调用失败，不要缓存代理或自动重试。
- 内置模块在控制台扩展装配前用 `life.expose(exposeServices(模块键, 声明, 实现, 授权函数))` 登记，授权函数必须核实具体资源和 ACL。调用方也须登记消费声明，按请求使用 `await extensions.clients(该登记对象, request, organizationId)`。不要向扩展直接暴露内部服务对象。

## 定时任务

声明 `capabilities.scheduler: { purpose: "生成日报" }`，`contributes.schedules` 最多 10 项，例如 `[{"key":"daily-summary","feature":"daily","title":"生成每日摘要","cron":"0 8 * * *","timeoutSeconds":600,"enabled":false}]`。服务端入口的处理器必须与声明一一对应。下面的示例还需要声明文件空间并在任务上指定 `storage: "default"`，功能声明为 `features: { daily: { name: "日报", requires: ["scheduler", "storage.default"] } }`，不需要业务页面或 POST 操作。

```js
export function activate() {
  return { schedules: {
    async "daily-summary"({ storage, signal, scheduledAt }) {
      const files = await storage.list("reports");
      signal.throwIfAborted();
      await storage.write("summary.json", JSON.stringify({ scheduledAt, files }));
    },
  } };
}
```

- `cron` 为五段数字表达式（分、时、日、月、周），北京时间，最小间隔一分钟。默认启用，超时默认 600 秒，允许 1–3600 秒。稳定键在同一安装内唯一，改名不改键。管理员覆盖优先，未覆盖的字段随版本更新。
- 卸载后重新安装时，重装包声明的所有任务均暂停自动调度，包括新任务。后续普通升级首次新增的任务仍按清单默认值生效。
- 任务上下文含 `installationId`、`scheduleKey`、`runId`、`trigger`（`scheduled` 或 `manual`）、`scheduledAt` 和 `signal`，没有 `actor` 和业务输入。`await config.read()` 只读，`await secrets.get(key)` 只提供本包声明的秘密字段。声明 `models` 后使用与 POST 相同的受控模型和预算。计划不是用户授权，不能代替用户执行个人操作。
- 必须等待所有异步工作完成，把 `signal` 传给外部调用，循环中检查取消。取消后，调度器等任务和下游服务处理器结束或对应 Worker 退出后，才允许同一任务再次执行。不要私建计时器，不返回业务数据；已发生的写入不回滚。不同任务可能并行，按业务键保证幂等。不要依赖补跑。调度关闭时普通操作仍可使用。
- 内置模块通过公开入口提供 `@mothership/scheduler` 的 `Provider`，`source` 取 `builtin`，`ownerId` 取稳定模块键，`owner` 和 `version` 用于展示。由应用在装配时将来源一起传给 `start`。不可停用的系统维护仍用宿主生命周期。

## 扩展文件存储

在 `capabilities.storage` 按空间键声明用途和 `permissions`（read、write、delete），在操作或任务中用 `storage` 选择一个空间。`default` 继承原安装文件，其余空间相互隔离。宿主不向页面提供对象存储地址或凭据。GET 只能读；写入和删除使用 POST 或 PUT。操作结束或取消后不要再使用该对象。不要把未经授权的文件路径直接交给客户端选择。

```js
// 管理操作中保存文本和二进制。写入同名文件会覆盖原内容。
await storage.write("docs/指南.md", "# 工作台");
await storage.write("index/v2/data.bin", new Uint8Array([1, 2]));
const text = await storage.read("docs/指南.md");
const bytes = await storage.readBytes("index/v2/data.bin");
const paths = await storage.list("docs/"); // ["docs/指南.md"]
if (await storage.exists("index/v1/data.bin")) await storage.delete("index/v1/data.bin");
```

- `read` 按 UTF-8 解码，`readBytes` 返回 `Uint8Array`，文件不存在时两者都返回 `null`。重复删除不报错。`list()` 递归列出全部文件，指定目录时末尾 `/` 可省略。返回相对于安装根的完整路径。
- `read`、`readBytes`、`write` 单文件最多 16 MiB，按字节计，暂无总容量限制。使用原始相对路径，不得含空段、`.` 或 `..` 路径段、反斜杠、冒号、百分号或控制字符。文件大小不改变操作输入和输出的长度限制。
- 同一安装实例的所有用户、组织和版本共用文件空间。需要按用户或组织隔离时，扩展须用宿主核验的 `actor` 判权和分区。SDK 隔离不同安装的路径，但独立 Worker 不是安全沙箱，不能用业务文件代替密钥配置。
- 建议使用带发布者前缀的稳定 `key`（如 `acme-guide`）。相同标识和版本不能换内容。升级、回退和兼容重装沿用原文件；宿主不迁移、也不回滚文件格式。扩展自行管理兼容性，例如原文共享、索引分放 `index/v1/` 和 `index/v2/`。

### 大文件传输

假设 `capabilities.storage.docs` 已声明 `read`、`write`，功能 `files` 在 `requires` 中包含 `storage.docs`。管理员操作示例：

```ts
const ticket = z.strictObject({ url: z.string(), size: z.int(), expiresAt: z.int() });
const upload = { key: "upload", method: "POST", feature: "files", storage: "docs", transfers: true,
  requires: ["extension.manage"], input: z.strictObject({ size: z.int().min(1) }), output: ticket };
// 服务端 handlers.upload：先检查业务条件，由扩展选择路径。
async function prepare({ storage, input }) {
  return storage.createUploadTicket("releases/tool.zip", input.size);
}
```

页面用 `api.call("upload", { size: file.size })` 取得票据，再 `fetch(url, { method: "PUT", body: file, credentials: "same-origin" })`。只使用宿主返回的同源相对地址，不改参数、不跟随外站链接。请求体是文件本身，非表单或 JSON。每张上传票据仅可提交一次，接受 1 字节至 256 MiB；成功按普通 API 返回 `{ size }` 数据。失败须重新申请。宿主将完整流写入私有存储，复核身份和权限后再替换文件索引。

上传票据绑定申请时的文件版本。同一路径的两次上传如果基于同一版本，只有先提交的会生效。申请后文件被创建、覆盖或删除，旧票据提交时返回 `409 EXTENSION_FILE_VERSION_CONFLICT`。请先核对当前文件，再决定是否重新申请上传，不要自动重试。普通 `storage.write()` 覆盖语义不变。

声明 `transfers: true` 的操作还可用 `storage.stat(path)` 获取 `{ size }` 或 `null`，用 `storage.createDownloadTicket(path)` 申请下载。申请下载需要读权限，申请上传需要写权限且操作不能是 GET。定时任务不签票。旧包无需重新打包，不会自动获得新接口。

### MCP 资源的只读文件

契约 2.2 的资源工具只支持显式的整空间只读授权。建议声明 `host: "^2.2.0"`，在 `resources[]` 中指定 `storage: { space: "components", readAll: true }` 和 `feature`。该功能须关联 `storage.components`，`capabilities.storage.components` 须声明 `read`。不声明 `storage` 就没有文件权限；工作台直接运行表单时也没有文件代理。

受管 MCP 调用的 `storage` 类型为 `ResourceStorage`，只提供 `list(directory?)`、`read(path)`、`readBytes(path)`、`stat(path)` 和 `createDownloadTicket(path)`。路径相对于声明的空间，不能切换空间或安装实例，也不能写入、删除或申请上传。

**兼容性**：不再接受 2.1 的 `pathField` 声明，不会自动将单文件权限升级到整个空间。移除 `ResourceFile` 类型和无参文件方法。未使用该声明的 2.0、2.1 包及普通操作的传输能力不受影响。

例如，给 `components` 单独存放可分发的安装包，资源声明 `fields: {}, inputs: { name: "组件名" }`。一个工具即可查出 `git/2.47.tar.gz` 和 `git/2.48.tar.gz`，每个版本返回独立的短期下载地址：

```ts
async function lookup({ storage, input }) {
  if (!storage || !/^[a-z0-9-]+$/.test(input.name)) return "[]";
  const paths = await storage.list(input.name);
  const matches = paths.filter(path => path.endsWith(".tar.gz")).slice(0, 5);
  return JSON.stringify(await Promise.all(matches.map(async path => ({
    path, ticket: await storage.createDownloadTicket(path),
  }))));
}
```

`readAll` 覆盖该空间已有和后续新增的全部文件。资源 ACL 不区分空间内的文件，不要混放私有文件或其他受众的数据。不同受众须分空间。已有草稿或历史版本（含已撤回版本）的资源键不能添加、移除或更换文件空间；需要改变范围时保留原键，使用新键创建资源并单独授权。由扩展筛选匹配项、限制一次返回的数量，避免超时和并发超限。只返回必要的元数据和票据，不把安装包正文放进模型上下文。

### 使用文件票据

- 控制台：`PUT`、`GET /api/v1/extensions/:id/files/:ticket`。携带原账号的登录会话，保留返回地址中的组织参数。
- 工作台：`GET /api/v1/runtime/extension-resources/:id/files/:ticket`。向受信的控制层发送同一工作台的有效运行凭据；Agent 调用还须携带原 `X-Mothership-Agent-Version`。不向模型传递凭据。
- 票据 5 分钟有效，`expiresAt` 为 Unix 毫秒。重启后重新申请。下载返回完整二进制文件，不支持断点续传；重试或携带 Range 仍重新鉴权。覆盖、删除后旧链接不能读取新内容。错误使用统一 JSON 结构。

## 服务端文本对话

每个模型用途必须显式填写 `stream`。仅普通聊天填 `false`；至少一个用途填 `true` 才会提供 `models.stream()`。这和页面操作是否使用 SSE 无关。在 `capabilities.models` 按用途声明如 `answer: { name: "问答", purpose: "回答文档问题", type: "chat", stream: true }`，并声明 POST 操作或任务。平台管理员在「模型网关 → 模型接入 → 授权 → 指定扩展」选择安装实例，再到「扩展预算」设置正数月预算。模型 ID 是模型的 UUID，不是别名；由扩展自己的管理流程选择，不能让普通请求指定上游地址或密钥。

```js
// 在服务端 handlers 中注册。modelId 来自扩展维护的受信任设置。
const createAsk = modelId => async function ask({ models, input }) {
  const { content } = await models.chat({ modelId, messages: [{ role: "user", content: input.question }] });
  return { answer: content };
}
```

只有声明能力的服务端 POST 处理器和定时任务收到 `models`。传入 1–32 条 `system`、`user` 或 `assistant` 纯文本消息，每条 1–8192 字符。`models.chat()` 返回完整文本，`models.stream()` 只返回文本增量。每次调用最多生成 2048 Tokens，累计 `content` 不超过 8192 字符。不接受额外参数、工具或自定义认证。操作结束、请求取消或超时后，不可复用调用能力。SDK 不保存对话；费用计入安装实例，已发往上游的请求仍可能计费。扩展服务端在独立 Bun 子进程中运行，不是安全沙箱，只安装可信代码。`models` 至少要声明一个用途，不需要时省略该字段。

## 流式操作

同一安装最多同时执行 32 个调用。普通和流式操作在申请调用槽时满载均返回 HTTP 429 和 `EXTENSION_CALL_LIMIT`。已开始传输的 SSE 仍通过空的 `error` 事件报告中断，不传递处理器异常。

进度通知不需要模型授权。在 `contributes.operations` 中声明 `{ key: "answer", method: "POST", stream: true, access: "authenticated", input: z.strictObject({ question: z.string() }), output: z.strictObject({ kind: z.string(), text: z.string() }) }`。`output` 约束每一段，不能漏字段或多传字段。需要模型时再声明 `models` 并完成授权和预算设置。

```js
// server.mjs：把异步生成器注册为 handlers.answer，modelId 由扩展确定。
const createAnswer = modelId => async function* answer({ models, input }) {
  yield { kind: "progress", text: "正在生成回答" };
  const messages = [{ role: "user", content: input.question }];
  if (!models?.stream) throw new Error("未声明模型流式能力");
  for await (const { content } of models.stream({ modelId, messages })) {
    yield { kind: "text", text: content };
  }
};

// web.mjs：在页面事件中调用，停止按钮调用 controller.abort()。
const controller = new AbortController();
for await (const part of api.stream("answer", { question }, controller.signal)) {
  if (part.kind === "progress") setProgress(part.text);
  else setAnswer(previous => previous + part.text);
}
```

流式操作只能用 `api.stream()`，普通操作仍用 `api.call()`。提前退出循环或页面卸载会取消接收。处理器应把 `signal` 传给外部请求，并在 `finally` 中清理资源。单次最长 5 分钟，连续 60 秒没有业务输出或累计数据帧超过 4 MiB 时中断。心跳不延长时限。流中异常或缺少结束帧时迭代抛错，页面应标记回答不完整，不要自动重试。问答页面将按钮标为「停止接收」，并提示「停止接收后，已发出的请求仍可能继续生成并计费」。取消后不能再发起模型调用。尚未收到响应头时中止上游请求；已经收到响应的流只在上游时限内继续读取以结算，不再交给扩展，结算结束后回收临时凭据。

<a id="navigation"></a>

## 选择菜单位置

先试 [navigation 清单](../../examples/console-extensions/navigation/extension.ts)和[页面模块](../../examples/console-extensions/navigation/web.mjs)。管理区的「运行概览」位于新的「可观测性」分组，「审计日志」独立显示，「数据源」进入已有的资源管理分组。工作区的「常用工具 → 快捷操作」、顶栏「导航帮助」和账号菜单「账号帮助」对所有登录账号开放。以下为 `contributes` 片段。

```json
{
  "groups": [
    { "key": "observability", "title": "可观测性", "icon": "LineChartOutlined", "order": 300 }
  ],
  "pages": [
    { "key": "overview", "title": "运行概览", "group": "observability", "order": 10 },
    { "key": "audit", "title": "审计日志", "group": null, "order": 350 },
    { "key": "sources", "title": "数据源", "group": "resources" }
  ]
}
```

- 页面用 `area` 选位置：`work` 进入工作区，`manage` 或省略进入管理区。工作区省略 `group` 为一级入口，内置「我的工作台」「我的用量」的顺序是 10、20。管理区省略 `group` 时普通页进入控制台扩展、资源进入资源管理。显式 `null` 表示一级入口。内置组 `organization`、`resources`、`extensions` 仅限管理区。资源替换页仍限管理区平台权限。
- 自定义分组只支持一级。每个使用方都要在自己的 `groups[]` 声明。键相同则标题、图标与顺序须完全一致，不能重定义内置分组。同标题不同键各自显示。组内无可见项时自动隐藏。
- 分组、页面和资源可以使用 [SDK 允许的图标](../../packages/console-sdk/src/index.ts)与整数 `order`。数值小的靠前，省略时排在已排序项后，同值优先内置项，再按稳定键排列。用户管理、组织与访问、资源管理、控制台扩展的顺序分别为 50、100、200、400。运行资源块固定在业务资源后。
- 页面地址为 `/extensions/{安装ID}/{页面键}`，资源地址为 `/extension-resources/{包键}.{资源键}`。调整分组或标题不会改变地址。发布前测试旧书签、刷新、无权直达、停用后访问、同组另一个包被卸载。

### 挂载点与访问范围

在 `slots` 中用 `at` 选择挂载点，填写 `key`、`title`，按需设置 `icon`、整数 `order`、`access` 和 `requires`。三个位置都由 `web.mjs` 返回 `slots: { [key]: 组件 }`。同一位置按 `order` 升序排列，未填写的排在最后；相同顺序按包键、声明键排列。

| `at` | 显示方式 | 组件参数与宿主限制 |
| --- | --- | --- |
| `header.actions` | 顶栏一个入口直接打开抽屉，多个收进快捷菜单 | 无参数 |
| `account.menu` | 账号菜单的设置和退出之间，点击打开抽屉 | 无参数 |
| `knowledge.detail.tabs` | 知识库详情的内置页签之后 | 仅 `{ knowledgeId }`，始终要求平台 `extension.read` 和 `knowledge.read` |

挂载点的最低权限与下表的 `access` 同时生效。例如把知识库页签设为 `organizationAdmin` 会额外要求当前组织的管理权限，设为 `authenticated` 也不会对普通成员开放。组件可用 `@mothership/console-sdk/web` 的 `SlotProps` 标注参数。宿主在打开时加载，关闭抽屉、离开扩展页签或失去入口权限时卸载并取消在途调用。不要直接操作宿主 DOM。

页面、挂载项和服务端操作独立设置 `access`，不从页面继承权限。比如声明接受 query 字符串的 search 操作，页面可调用 `api.call("search", {query:"首页"})`。同包的后台配置 PUT 不声明 `access`，普通账号直接请求仍返回 403。

| access | 服务端要求 | 场景 |
| --- | --- | --- |
| `authenticated` | 有效登录，无需加入组织 | 查询公开给登录账号的帮助信息 |
| `organization` | 当前组织有效成员 | 查看本团队报表 |
| `organizationAdmin` | 有效成员且具备 `organizationExtension.manage` | 维护本团队的报表规则 |
| `platform` 或省略 | `extension.read`；PUT 还要 `extension.configure` | 查看或配置实例级数据 |

组织操作从 `actor` 读取 `organizationId`、`memberId` 和加入代次 `generation`。宿主用 `organizationId` 查询参数指定目标组织，服务端按会话重新解析，跨组织请求不沿用原成员身份。业务数据仍需由处理器按该组织隔离。其他范围只有 `actor.userId`。`await config.read()` 和 `await secrets.get(key)` 按操作范围读取：平台操作和定时任务仅读平台值，`authenticated` 仅读本人值，组织操作仅读当前组织值。即使调用者是平台管理员也不能跨范围读取。处理器仅能在平台 PUT 操作中更新配置。

### 资源页怎么选

| 业务需求 | 清单与责任 |
| --- | --- |
| 平台管理版本和授权 | 声明 `resources[]` 即生成独立列表、草稿、版本、授权及引用页。例如[报表模板](../../examples/console-extensions/enterprise/extension.ts) |
| 沿用平台资源，自定义界面 | 同包声明 `pages[]` 项和 `web.mjs` 组件，在对应资源上加 `"pageKey": "templates"` 指向该页面键。入口只显示一次，标题、位置与地址由资源决定 |
| 保存即生效，无业务版本 | 只声明 `pages[]`，按需放入 `resources` 分组。通过下节的操作接口访问自有服务，服务端负责持久化、校验身份和授权。插件包仍需版本号 |

`pageKey` 必须指向本包存在且未被其他资源绑定的页。页面需同时满足 `extensionResource.read`、`extension.read` 和额外动作要求。绑定只替换界面，SDK 不会自动注入资源管理客户端。需要操作平台资源时先核对已有受控接口，缺少能力时在主线增加扩展点。不得直接访问主线表。自管业务不会自动接入平台 ACL、工作台工具或 Agent 固定依赖。通用页面不执行草稿工具。

## 页面、知识库页签与配置

字段必须有 `title` 和 `type`。`scope` 为 platform（默认）、organization、user；按安装与实际归属分别加密和校验修订。平台需 `extension.read` 和 `extension.configure`，组织需当前组织的 `organizationExtension.manage`，个人只允许本人。宿主表单读取已保存值；`apply: "immediate"` 默认即时生效，`"restart"` 在下次激活生效，处理器只读运行值。后台任务只能读平台配置。secret 禁止默认值，只显示是否配置；JSON 仅放公开数据，不得嵌套密钥。普通登录操作只能读取自己的字段，组织操作只读取当前组织的字段。

自定义配置页用 `register` 传入的 `config.canEdit(scope)`、`await config.read(scope)` 和 `await config.update(scope, revision, values)`。与自动表单共用接口，不能指定其他用户或组织。平台专用操作也可在处理器内按修订写入。
参照 [清单](../../examples/console-extensions/langfuse/extension.ts)、[服务端](../../examples/console-extensions/langfuse/server.mjs)和[页面](../../examples/console-extensions/langfuse/web.mjs)。示例保存一个平台项目名和密钥，知识库页签展示配置状态。它不会访问 Langfuse。

| 契约 | 用法 |
| --- | --- |
| `pages`、`slots` | 页面路径为 `/extensions/$id/$pageKey`。挂载项按 `at` 指定位置，参数由宿主提供，见[挂载点与访问范围](#挂载点与访问范围)。视觉布局与语义变量遵循[品牌与视觉基础](design-system/foundations.md)和[页面模式](design-system/patterns.md)，复用 `--ms-*` 变量、宿主提供的 `ui` 组件和语义状态色，避免写死颜色或像素圆角 |
| `register({React,ui,api,useText,config})` | 命名导出，返回按键索引的 pages 和 slots 组件。共享 Button、Input、Alert、Space、Card、Typography、Form。示例使用 React.createElement，保留宿主的明暗主题 |
| `operations` | 每项包含 key、method、output，可选 input、access 和 requires。GET 不带输入，POST 接收业务输入，PUT 仅用于平台配置。input 和 output 使用严格 Zod 对象 |
| `api.canCall(key)`、`api.call(key,input?,signal?)` | 分别用于入口展示和调用。宿主按声明选择方法、绑定账号和生效代次。卸载后取消请求，组件自行清理监听和定时器 |
| `api.stream(key,input?,signal?)` | 消费声明为流式的 POST 操作，按段返回 `output` 对象，见[流式操作](#流式操作) |
| `handlers[key]({actor,input,config,secrets,signal})` | 使用宿主验证的 actor，返回声明的业务对象。不要自行包装 HTTP 响应，也不能把页面传入的资源 ID 当成授权证明 |
| `config` | 字段类型为 string、number、boolean、secret、select、multiSelect 或 json。`await config.read()` 返回 revision、公开 values 和已填写字段名 configured。PUT 内调用 `await config.update(input.revision, patch)`，冲突重读后再提交。`await secrets.get(key)` 仅供服务端使用 |

TypeScript 项目可从 `@mothership/console-sdk/server` 和 `@mothership/console-sdk/web` 分别导入 `Activate<typeof extension>` 和 `Register<typeof extension>` 作为入口签名。GET 无论省略输入声明还是声明空对象，都用 `api.call("status")`，不传请求体。未声明输入的 PUT 和 POST 由宿主发送空对象。使用 `import type`，确保不会打包第二个运行时。

条目上的 `requires` 可增加必须同时具备的平台动作，组织范围还可追加 `member.read` 等组织动作。禁止未知动作及需要资源 ACL 或本人归属校验的动作。操作仅处理本包逻辑，涉及既有业务资源的新读写需要主线提供受控接口。

调试时检查 `GET /api/console-extensions/catalog` 和 `/api/v1/extensions/:id/operations/:operation`。前者返回允许的贡献和 generation。后者使用 `X-Mothership-Generation`，写入还校验 Origin。优先从 SDK 调用，避免遗漏账号绑定。确认密钥只进入 PUT 请求，不出现在状态响应或管理列表。

## 目录和知识库策略

[企业清单](../../examples/console-extensions/enterprise/extension.ts) 用 `directory:true` 开启来源，`knowledgePolicy:true` 允许知识库选用其组或部门。目录包不声明在线 config。管理员在「组织与访问 → 企业目录」导入完整快照，示例如下。替换账号、组织、过期时间和修订。每次全量覆盖，漏掉的关系会被移除。

```json
{
  "revision": 1,
  "expiresAt": "2030-01-01T00:00:00Z",
  "users": [{ "externalUserId": "staff-42", "userId": "平台用户ID" }],
  "departments": [{
    "departmentId": "sales", "name": "销售部",
    "organizationId": "11111111-1111-4111-8111-111111111111", "externalUserIds": ["staff-42"]
  }],
  "groups": [{
    "groupId": "reviewers", "name": "复核组",
    "organizationIds": ["11111111-1111-4111-8111-111111111111"], "externalUserIds": ["staff-42"]
  }]
}
```

- 快照最大 2 MiB，最多 10000 位用户，部门和组各 1000 个。身份匹配使用平台 ID 和显式组织关系。先建账号和成员，再导入。用户详情需要 user.read。
- 管理页从 `GET /api/enterprise-directories` 读取来源及 generation。`PUT /api/enterprise-directories/:id/snapshot` 请求为 `{generation,snapshot}`。`POST /api/enterprise-directories/:id/freeze` 请求为 `{generation}`。使用管理会话和可信 Origin。没有后台轮询企业通讯录的连接器。
- 知识库「授权与引用」内预览再确认。需 knowledge.read、knowledge.grant 和 extension.bindPolicy。`POST /api/knowledge/:id/group-policy/preview` 发送库 revision 和 policy，policy 取 `{sourceId,kind,externalId}` 或 null，kind 为 group 或 department。`PUT /api/knowledge/:id/group-policy` 增加 previewId。审批间隔中若受众、来源或引用改变则重新预览。
- 验收时让张三通过 A 组织或个人直授进入原范围，再绑定复核组。移出组后，列表、直接调用、普通对话与 Agent 都应失去该库。未获原授权的组员不能借策略取得访问。验证快照过期、成员重新加入、冻结和恢复。

## 只读资源与 Agent

[报表工具](../../examples/console-extensions/enterprise/server.mjs) 的 `resources.report({definition,input,signal})` 只接收已授权版本的定义、用户输入和取消信号。`fields` 定义管理员表单，`inputs` 定义调用参数，键对应必填字符串，值是界面标签。两者各最多 16 项。tool 是 MCP 名称，description 描述用途。返回纯文本，最多 65536 字符，10 秒超时。修改工具语义要提升 protocol。

1. 在「资源管理 → 报表模板」创建模板并发布 v1，模板写 `v1 {period}`。给测试成员授权，创建选择此版本的 Agent 并发布。
2. 将模板改为 `v2 {period}`，发布 v2。工作台直接运行和普通对话应返回 v2，原 Agent 仍返回 v1。更新依赖并重新发布 Agent 后才使用 v2。
3. 关闭普通对话加载，不应影响合法的固定依赖。撤销 ACL、停用包、修改协议或跨类型调用应被拒绝。用不支持该协议的旧客户端确认仍能使用无关资源。

## 品牌字段与发布检查

名称必填，最长 64 字符。title、loginHeading 最长 96 字符，loginCopy 最长 240 字符。preset 选 forest、ocean 或 plum，或单独指定 primary 为六位十六进制色值。logo、favicon 为 PNG data URL，各不超过 64 KiB 和 1024×1024，loginBackground 不超过 512 KiB 和 4096×4096。所有字段登录前可见。

上线前检查未登录 401、无权直调 403、参数错误 422、升级后旧代次 409、停用并重启后 404。保留一份已验证的旧包和旧配置备份。用 `host: "^1"` 在契约 2 上打包应显示不兼容。核对接口变动后更新入口、范围和包版本，再做完整回归。主线允许破坏性升级，不承诺同时运行多代契约。

## 声明式视觉主题

主题由控制台扩展管理，可同时用于控制台、登录页和受管工作台。详见[主题扩展规范](theme-extension.md)和[最小示例](../../examples/console-extensions/minimal-theme/)。

控制台使用宿主的中英文。扩展自己的页面、菜单和配置标题使用 `locales` 与 `useText()`。部署方可通过 `appearance.loginHeading`、`appearance.loginCopy` 设置固定登录标题和说明。主题不能改写任何词典或控制页面布局和操作。
