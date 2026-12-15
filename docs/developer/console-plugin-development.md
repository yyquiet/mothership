# 开发 Mothership 控制台扩展

目标是把企业定制留在独立仓库。本文对应 `@mothership/console-sdk` 1.2.0 和 Bun 1.4。先从[能力表](../arch/console-extensions.md)确认扩展点。需要在原生 DSH 中投稿应用时，改用 [DSH 插件开发 Skill](../../packages/dsh-integration/image/skills/mothership-plugin-development/SKILL.md)。

可将 [mothership-console-plugin-development](../../skills/mothership-console-plugin-development/) 整个目录复制到企业仓库的 `.agents/skills/`，让编码助手按公开契约开发。无需安装 Mothership 服务端包。

## 从空目录得到第一个包

1. 在「管理 → 控制台扩展 → 扩展管理」确认宿主 SDK 版本。SDK 随源码提供，不假定 npm 公共仓库已有发布。平台维护者从对应版本的源码根目录执行一次以下命令，把生成的 `mothership-console-sdk-1.2.0.tgz` 交给企业开发者。

```sh
bun install --frozen-lockfile
(cd packages/console-sdk && bun pm pack)
```

2. 在独立目录放入上面的 tgz，运行以下命令。纯品牌包只需一份清单。

```sh
bun init -y
bun add ./mothership-console-sdk-1.2.0.tgz
cat > manifest.json <<'JSON'
{
  "format": 1,
  "key": "acme-brand",
  "version": "1.0.0",
  "sdk": "^1.1.0",
  "appearance": { "name": "青屿协作", "preset": "ocean" }
}
JSON
bun run ms-console-pack
bun -e 'import {unpack} from "@mothership/console-sdk"; console.log(unpack(await Bun.file("extension.zip").bytes()).manifest.key)'
```

3. 最后一条命令应打印 `acme-brand`。将 `extension.zip` 和打印的 SHA-256 分开核对。管理员按[安装步骤](../operations/console-extensions.md)确认并重启控制层。预期未登录页、已登录侧栏、浏览器标题和支持当前适配器的 DSH 更新为青屿品牌。停用后再次重启，应恢复默认外观。一次只启用一个品牌包。

4. 要试用完整示例，在不同空目录安装同一 SDK，分别复制 [langfuse](../../examples/console-extensions/langfuse/)、[navigation](../../examples/console-extensions/navigation/) 或 [enterprise](../../examples/console-extensions/enterprise/) 目录里的文件，再执行 `bun run ms-console-pack`。企业样例包括品牌，测试前停用上面的最小包。

## 稳定键、入口与信任

- `format:1` 表示清单格式，`key` 是稳定包键，`version` 是包版本，`sdk` 是宿主必须满足的 semver 范围。`requires` 可声明 pages、operations、models、storage、schedules、knowledge.detail.tabs、directory、knowledge.policy、appearance、resources。声明键使用小写字母开头的小写字母、数字与短横线，最长 64 字符。相同类别不允许重名。换包键会产生不同安装 ID。
- 只打包 `manifest.json` 和所需的 `server.mjs`、`web.mjs`。每个入口预先构建为独立 ESM 文件，不引入其他模块、自带 React 或依赖安装脚本。打包器生成确定性、无压缩 ZIP，整个文件（含 ZIP 头）最大 64 MiB。打包超过 4 MiB 的扩展时，打包端 SDK 和控制台都需更新到支持 64 MiB 的构建。宿主重新校验字节、权限、图片和资源约束。请勿用其他工具重压。
- `activate({installationId})` 只登记服务端处理器，返回 `{handlers,resources,dispose}` 中需要的部分。名称与声明一一对应。初始化不要写业务数据，清理函数应能重复调用。异步初始化和普通操作限时 10 秒，声明 models 的非流式 POST 操作限时 60 秒，流式操作另计，调用外部服务要传递 signal，限制目标与返回体。同步死循环不受异步超时保护。
- 服务端代码具有宿主进程权限，页面具有登录用户的同源访问能力。SDK 提供调用约定，不能隔离恶意包。禁止在清单、浏览器、工具参数、日志或成员沙盒中放密钥。敏感字段通过管理操作写入。先在独立测试实例审查代码和依赖。

## 定时任务

清单使用 `"sdk":"^1.1.0"`，`requires` 加入 `schedules`。顶层 `schedules` 最多 10 项，例如 `[{"key":"daily-summary","title":"生成每日摘要","cron":"0 8 * * *","timeoutSeconds":600,"enabled":false}]`。服务端入口的处理器必须与声明一一对应。下面的示例还需要声明 `storage`，不需要业务页面或 POST 操作。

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
- 任务上下文含 `installationId`、`scheduleKey`、`runId`、`trigger`（`scheduled` 或 `manual`）、`scheduledAt` 和 `signal`，没有 `actor` 和业务输入。`config.read()` 只读，`secrets.get()` 只提供本包声明的秘密字段。声明 `models` 后使用与 POST 相同的受控模型和预算。计划不是用户授权，不能代替用户执行个人操作。
- 必须等待所有异步工作完成，把 `signal` 传给外部调用，循环中检查取消。不要私建计时器，不返回业务数据；已发生的写入不回滚。不同任务可能并行，按业务键保证幂等。不要依赖补跑。调度关闭时普通操作仍可使用。
- 内置模块通过公开入口提供 `@mothership/scheduler` 的 `Provider`，`source` 取 `builtin`，`ownerId` 取稳定模块键，`owner` 和 `version` 用于展示。由应用在装配时将来源一起传给 `start`。不可停用的系统维护仍用宿主生命周期。

## 扩展文件存储

清单顶层的 `requires` 加入 `"storage"`。宿主只在已授权的服务端操作和定时任务中提供 `storage`，不向页面提供存储地址或凭据。GET 只能读；写入和删除使用 POST 或 PUT。操作结束或取消后不要再使用该对象。不要把未经授权的文件路径直接交给客户端选择。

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
- 单文件最多 16 MiB，按字节计，暂无总容量限制。使用原始相对路径，不得含空段、`.` 或 `..` 路径段、反斜杠、冒号、百分号或控制字符。文件大小不改变操作输入和输出的长度限制。
- 同一安装实例的所有用户、组织和版本共用文件空间。需要按用户或组织隔离时，扩展须用宿主核验的 `actor` 判权和分区。SDK 隔离不同安装的路径，但同进程扩展不是安全沙箱，不能用业务文件代替密钥配置。
- 建议使用带发布者前缀的稳定 `key`（如 `acme-guide`）。相同标识和版本不能换内容。升级、回退和兼容重装沿用原文件；宿主不迁移、也不回滚文件格式。扩展自行管理兼容性，例如原文共享、索引分放 `index/v1/` 和 `index/v2/`。

## 服务端文本对话

在清单顶层填写 `"requires": ["operations", "models"]`，并声明 POST 操作，例如 `{"key":"ask","method":"POST","access":"authenticated","input":{"question":"string"},"output":{"answer":"string"}}`。平台管理员在「模型网关 → 模型接入 → 授权 → 指定扩展」选择安装实例，再到「扩展预算」设置正数月预算。模型 ID 是模型的 UUID，不是别名；由扩展自己的管理流程选择，不能让普通请求指定上游地址或密钥。

```js
// 在服务端 handlers 中注册。modelId 来自扩展维护的受信任设置。
const createAsk = modelId => async function ask({ models, input }) {
  const { content } = await models.chat({ modelId, messages: [{ role: "user", content: input.question }] });
  return { answer: content };
}
```

只有声明能力的服务端 POST 处理器和定时任务收到 `models`。传入 1–32 条 `system`、`user` 或 `assistant` 纯文本消息，每条 1–8192 字符。`models.chat()` 返回完整文本，`models.stream()` 只返回文本增量。每次调用最多生成 2048 Tokens，累计 `content` 不超过 8192 字符。不接受额外参数、工具或自定义认证。操作结束、请求取消或超时后，不可复用调用能力。SDK 不保存对话；费用计入安装实例，已发往上游的请求仍可能计费。扩展与控制层同进程，只安装可信代码。

## 流式操作

进度通知不需要模型授权。在 `operations` 中声明 `{"key":"answer","method":"POST","stream":true,"access":"authenticated","input":{"question":"string"},"output":{"kind":"string","text":"string"}}`。`output` 约束每一段，不能漏字段或多传字段。需要模型时再声明 `models` 并完成授权和预算设置。

```js
// server.mjs：把异步生成器注册为 handlers.answer，modelId 由扩展确定。
const createAnswer = modelId => async function* answer({ models, input }) {
  yield { kind: "progress", text: "正在生成回答" };
  const messages = [{ role: "user", content: input.question }];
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

流式操作只能用 `api.stream()`，普通操作仍用 `api.call()`。提前退出循环或页面卸载会取消接收。处理器应把 `signal` 传给外部请求，并在 `finally` 中清理资源。单次最长 5 分钟，连续 60 秒没有业务输出或累计数据帧超过 4 MiB 时中断。心跳不延长时限。流中异常或缺少结束帧时迭代抛错，页面应标记回答不完整，不要自动重试。问答页面将按钮标为「停止接收」，并提示「停止接收后，已发出的请求仍可能继续生成并计费」。取消后不能再发起模型调用；宿主只在上游时限内读取已发出的流以结算，不再交给扩展，结算结束后回收临时凭据。

<a id="navigation"></a>

## 选择菜单位置

先试 [navigation 清单](../../examples/console-extensions/navigation/manifest.json)和[页面模块](../../examples/console-extensions/navigation/web.mjs)。管理区的「运行概览」位于新的「可观测性」分组，「审计日志」独立显示，「数据源」进入已有的资源管理分组。工作区的「常用工具 → 快捷操作」、顶栏「导航帮助」和账号菜单「账号帮助」对所有登录账号开放。新入口需配套使用同一源码构建的 SDK 和宿主，不以旧发布包的版本号判断支持情况。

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

- 原有 1.0.0 包不需要补写导航字段。使用这些新字段时建议声明 `"sdk": "^1.1.0"`，旧宿主无法解析它们。
- 页面用 `area` 选位置：`work` 进入工作区，`manage` 或省略进入管理区。工作区省略 `group` 为一级入口，内置「我的工作台」「我的用量」的顺序是 10、20。管理区省略 `group` 时普通页进入控制台扩展、资源进入资源管理。显式 `null` 表示一级入口。内置组 `organization`、`resources`、`extensions` 仅限管理区。资源替换页仍限管理区平台权限。
- 自定义分组只支持一级。每个使用方都要在自己的 `groups[]` 声明。键相同则标题、图标与顺序须完全一致，不能重定义内置分组。同标题不同键各自显示。组内无可见项时自动隐藏。
- 分组、页面和资源可以使用 [SDK 允许的图标](../../packages/console-sdk/src/index.ts)与整数 `order`。数值小的靠前，省略时排在已排序项后，同值优先内置项，再按稳定键排列。用户管理、组织与访问、资源管理、控制台扩展的顺序分别为 50、100、200、400。运行资源块固定在业务资源后。
- 页面地址为 `/extensions/{安装ID}/{页面键}`，资源地址为 `/extension-resources/{包键}.{资源键}`。调整分组或标题不会改变地址。发布前测试旧书签、刷新、无权直达、停用后访问、同组另一个包被卸载。

### 挂载点与访问范围

在 `slots` 中用 `at` 选择挂载点，填写 `key`、`title`，按需设置 `icon`、整数 `order`、`access` 和 `requires`。三个位置都由 `web.mjs` 返回 `slots: { [key]: 组件 }`。同一位置按 `order` 升序排列，未填写的排在最后；相同顺序按包键、声明键排列。清单顶层 `requires` 声明用到的挂载点和 `groups` 等能力。

| `at` | 显示方式 | 组件参数与宿主限制 |
| --- | --- | --- |
| `header.actions` | 顶栏一个入口直接打开抽屉，多个收进快捷菜单 | 无参数 |
| `account.menu` | 账号菜单的设置和退出之间，点击打开抽屉 | 无参数 |
| `knowledge.detail.tabs` | 知识库详情的内置页签之后 | 仅 `{ knowledgeId }`，始终要求平台 `extension.read` 和 `knowledge.read` |

挂载点的最低权限与下表的 `access` 同时生效。例如把知识库页签设为 `organizationAdmin` 会额外要求当前组织的管理权限，设为 `authenticated` 也不会对普通成员开放。旧页签无需修改或重新打包。组件可用 `@mothership/console-sdk/web` 的 `SlotProps` 标注参数。宿主在打开时加载，关闭抽屉、离开扩展页签或失去入口权限时卸载并取消在途调用。不要直接操作宿主 DOM。

页面、挂载项和服务端操作独立设置 `access`，不从页面继承权限。比如把 `search` 声明为 `{"key":"search","method":"POST","access":"authenticated","input":{"query":"string"},"output":{"matched":"boolean"}}`，页面可调用 `api.call("search", {query:"首页"})`。同包的后台配置 PUT 不声明 `access`，普通账号直接请求仍返回 403。

| access | 服务端要求 | 场景 |
| --- | --- | --- |
| `authenticated` | 有效登录，无需加入组织 | 查询公开给登录账号的帮助信息 |
| `organization` | 当前组织有效成员 | 查看本团队报表 |
| `organizationAdmin` | 有效成员且具备 `organizationExtension.manage` | 维护本团队的报表规则 |
| `platform` 或省略 | `extension.read`；PUT 还要 `extension.configure` | 查看或配置实例级数据 |

组织操作从 `actor` 读取 `organizationId`、`memberId` 和加入代次 `generation`。宿主用 `organizationId` 查询参数指定目标组织，服务端按会话重新解析，跨组织请求不沿用原成员身份。业务数据仍需由处理器按该组织隔离。其他范围只有 `actor.userId`。非平台操作即使由平台管理员调用，也不能读取安装配置、取密钥或更新配置。

### 资源页怎么选

| 业务需求 | 清单与责任 |
| --- | --- |
| 平台管理版本和授权 | 声明 `resources[]` 即生成独立列表、草稿、版本、授权及引用页。例如[报表模板](../../examples/console-extensions/enterprise/manifest.json) |
| 沿用平台资源，自定义界面 | 同包声明 `pages[]` 项和 `web.mjs` 组件，在对应资源上加 `"pageKey": "templates"` 指向该页面键。入口只显示一次，标题、位置与地址由资源决定 |
| 保存即生效，无业务版本 | 只声明 `pages[]`，按需放入 `resources` 分组。通过下节的操作接口访问自有服务，服务端负责持久化、校验身份和授权。插件包仍需版本号 |

`pageKey` 必须指向本包存在且未被其他资源绑定的页。页面需同时满足 `extensionResource.read`、`extension.read` 和额外动作要求。绑定只替换界面，SDK 不会自动注入资源管理客户端。需要操作平台资源时先核对已有受控接口，缺少能力时在主线增加扩展点。不得直接访问主线表。自管业务不会自动接入平台 ACL、工作台工具或 Agent 固定依赖。通用页面不执行草稿工具。

## 页面、知识库页签与配置

参照 [清单](../../examples/console-extensions/langfuse/manifest.json)、[服务端](../../examples/console-extensions/langfuse/server.mjs)和[页面](../../examples/console-extensions/langfuse/web.mjs)。示例保存一个平台项目名和密钥，知识库页签展示配置状态。它不会访问 Langfuse。

| 契约 | 用法 |
| --- | --- |
| `pages`、`slots` | 页面路径为 `/extensions/$id/$pageKey`。挂载项按 `at` 指定位置，参数由宿主提供，见[挂载点与访问范围](#挂载点与访问范围) |
| `register({React,ui,api})` | 命名导出，返回按键索引的 pages 和 slots 组件。共享 Button、Input、Alert、Space、Card、Typography、Form。示例使用 React.createElement，保留宿主的明暗主题 |
| `operations` | 每项包含 key、method、output，可选 input、access 和 requires。GET 不带输入，POST 接收业务输入，PUT 仅用于平台配置。input 和 output 是字段名到 string、number 或 boolean 的映射，所有声明字段必填，不允许额外字段，单个字符串最多 8192 字符 |
| `api.canCall(key)`、`api.call(key,input?,signal?)` | 分别用于入口展示和调用。宿主按声明选择方法、绑定账号和生效代次。卸载后取消请求，组件自行清理监听和定时器 |
| `api.stream(key,input?,signal?)` | 消费声明为流式的 POST 操作，按段返回 `output` 对象，见[流式操作](#流式操作) |
| `handlers[key]({actor,input,config,secrets,signal})` | 使用宿主验证的 actor，返回声明的业务对象。不要自行包装 HTTP 响应，也不能把页面传入的资源 ID 当成授权证明 |
| `config` | 清单声明字段为 string 或 secret。`config.read()` 返回 revision、公开 values 和已填写字段名 configured。PUT 内调用 `await config.update(input.revision, patch)`，冲突重读后再提交。`secrets.get(key)` 仅供服务端使用 |

TypeScript 项目可从 `@mothership/console-sdk/server` 和 `@mothership/console-sdk/web` 分别导入类型 Activate 和 Register。使用 `import type`，确保不会打包第二个运行时。

条目上的 `requires` 可增加必须同时具备的平台动作，组织范围还可追加 `member.read` 等组织动作。禁止未知动作及需要资源 ACL 或本人归属校验的动作。操作仅处理本包逻辑，涉及既有业务资源的新读写需要主线提供受控接口。

调试时检查 `GET /api/console-extensions/catalog` 和 `/api/v1/extensions/:id/operations/:operation`。前者返回允许的贡献和 generation。后者使用 `X-Mothership-Generation`，写入还校验 Origin。优先从 SDK 调用，避免遗漏账号绑定。确认密钥只进入 PUT 请求，不出现在状态响应或管理列表。

## 目录和知识库策略

[企业清单](../../examples/console-extensions/enterprise/manifest.json) 用 `directory:true` 开启来源，`knowledgePolicy:true` 允许知识库选用其组或部门。目录包不声明在线 config。管理员在「组织与访问 → 企业目录」导入完整快照，示例如下。替换账号、组织、过期时间和修订。每次全量覆盖，漏掉的关系会被移除。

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

## 即时生命周期

默认重启生效。使用 SDK 1.2.0，清单声明 `"sdk": "^1.2.0", "lifecycle": { "hotReload": true }`，才可申请即时切换。安装检查目标版本，停用检查运行版本，升级和回退同时检查两端。不包含 `appearance`、`directory`、`knowledgePolicy` 或 `resources` 的清单支持不重启控制层的安装、启用、停用、换版、回退和重装；涉及任一重启能力时整包仍走重启切换。激活入口必须可重复执行并对应声明的 `handlers`、`resources` 或 `schedules`，清理放在 `Contribution.dispose`。服务端处理器和定时任务应把 `signal` 传给外部请求、存储与模型调用，并在取消后尽快退出；不要保留未注销的进程级监听或私有计时器，也不要假设进程会重启。宿主在停用或切换代次时撤销信号、取消模型/文件能力和调度，旧代次请求按代次返回 409，新请求按停用返回 404。页面和挂载项随目录刷新事件更新，已打开的旧页面会退出。

即时卸载只是注销代码与调用 `dispose()`，同进程 Bun 不保证释放已加载 ES 模块内存；频繁升级后需要运维安排控制层重启。验证时在不重启进程的情况下覆盖启用、停用、升级成功、升级失败保留旧版本、回退、卸载、重装、旧代次 409、停用后 404、调度取消和跨标签页入口刷新。

上线前检查未登录 401、无权直调 403、参数错误 422、升级后旧代次 409、停用后 404（涉及重启能力的包需重启后确认）。保留一份已验证的旧包和旧配置备份。用 `sdk:"^2.0.0"` 在 1.2.0 SDK 上打包应显示不兼容。核对接口变动后更新入口、范围和包版本，再做完整回归。主线允许破坏性升级，不承诺同时运行多代 SDK。
