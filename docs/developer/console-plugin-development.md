# 开发 Mothership 控制台扩展

目标是把企业定制留在独立仓库。本文对应 `@mothership/console-sdk` 1.0.0 和 Bun 1.4。先从[能力表](../arch/console-extensions.md)确认扩展点。需要在原生 DSH 中投稿应用时，改用 [DSH 插件开发 Skill](../../packages/dsh-integration/image/skills/mothership-plugin-development/SKILL.md)。

可将 [mothership-console-plugin-development](../../skills/mothership-console-plugin-development/) 整个目录复制到企业仓库的 `.agents/skills/`，让编码助手按公开契约开发。无需安装 Mothership 服务端包。

## 从空目录得到第一个包

1. 在「管理 → 资源管理 → 控制台扩展」确认宿主 SDK 版本。SDK 随源码提供，不假定 npm 公共仓库已有发布。平台维护者从对应版本的源码根目录执行一次以下命令，把生成的 `mothership-console-sdk-1.0.0.tgz` 交给企业开发者。

```sh
bun install --frozen-lockfile
(cd packages/console-sdk && bun pm pack)
```

2. 在独立目录放入上面的 tgz，运行以下命令。纯品牌包只需一份清单。

```sh
bun init -y
bun add ./mothership-console-sdk-1.0.0.tgz
cat > manifest.json <<'JSON'
{
  "format": 1,
  "key": "acme-brand",
  "version": "1.0.0",
  "sdk": "^1.0.0",
  "appearance": { "name": "青屿协作", "preset": "ocean" }
}
JSON
bun run ms-console-pack
bun -e 'import {unpack} from "@mothership/console-sdk"; console.log(unpack(await Bun.file("extension.zip").bytes()).manifest.key)'
```

3. 最后一条命令应打印 `acme-brand`。将 `extension.zip` 和打印的 SHA-256 分开核对。管理员按[安装步骤](../operations/console-extensions.md)确认并重启控制层。预期未登录页、已登录侧栏、浏览器标题和支持当前适配器的 DSH 更新为青屿品牌。停用后再次重启，应恢复默认外观。一次只启用一个品牌包。

4. 要试用完整示例，在不同空目录安装同一 SDK，分别复制 [langfuse](../../examples/console-extensions/langfuse/) 或 [enterprise](../../examples/console-extensions/enterprise/) 目录里的文件，再执行 `bun run ms-console-pack`。企业样例包括品牌，测试前停用上面的最小包。

## 稳定键、入口与信任

- `format:1` 表示清单格式，`key` 是稳定包键，`version` 是包版本，`sdk` 是宿主必须满足的 semver 范围。`requires` 可声明 pages、operations、knowledge.detail.tabs、directory、knowledge.policy、appearance、resources。声明键使用小写字母开头的小写字母、数字与短横线，最长 64 字符。相同类别不允许重名。换包键会产生不同安装 ID。
- 只打包 `manifest.json` 和所需的 `server.mjs`、`web.mjs`。每个入口预先构建为独立 ESM 文件，不引入其他模块、自带 React 或依赖安装脚本。打包器生成确定性、无压缩 ZIP，最大 4 MiB。宿主重新校验字节、权限、图片和资源约束。请勿用其他工具重压。
- `activate({installationId})` 只登记服务端处理器，返回 `{handlers,resources,dispose}` 中需要的部分。名称与声明一一对应。初始化不要写业务数据，清理函数应能重复调用。异步初始化和操作设有 10 秒期限，调用外部服务要传递 signal，限制目标与返回体。同步死循环不受异步超时保护。
- 服务端代码具有宿主进程权限，页面具有登录用户的同源访问能力。SDK 提供调用约定，不能隔离恶意包。禁止在清单、浏览器、工具参数、日志或成员沙盒中放密钥。敏感字段通过管理操作写入。先在独立测试实例审查代码和依赖。

## 页面、知识库页签与配置

参照 [清单](../../examples/console-extensions/langfuse/manifest.json)、[服务端](../../examples/console-extensions/langfuse/server.mjs)和[页面](../../examples/console-extensions/langfuse/web.mjs)。示例保存一个平台项目名和密钥，知识库页签展示配置状态。它不会访问 Langfuse。

| 契约 | 用法 |
| --- | --- |
| `pages`、`slots` | 每项包含 key、title、可选 requires。页签还填 `at:"knowledge.detail.tabs"`。页面路径为 `/extensions/$id/$pageKey`，页签仅接收 knowledgeId |
| `register({React,ui,api})` | 命名导出，返回按键索引的 pages 和 slots 组件。共享 Button、Input、Alert、Space、Card、Typography、Form。示例使用 React.createElement，保留宿主的明暗主题 |
| `operations` | 每项包含 key、method、output，可选 input 和 requires。GET 不带输入，PUT 接受 JSON。input 和 output 是字段名到 string、number 或 boolean 的映射，所有声明字段必填，不允许额外字段，单个字符串最多 8192 字符 |
| `api.canCall(key)`、`api.call(key,input?,signal?)` | 分别用于入口展示和调用。宿主按声明选择方法、绑定账号和生效代次。卸载后取消请求，组件自行清理监听和定时器 |
| `handlers[key]({actor,input,config,secrets,signal})` | actor 只含已验证的 userId。返回声明的业务对象。不要自行包装 HTTP 响应，也不能把页面传入的知识库 ID 当成授权证明 |
| `config` | 清单声明字段为 string 或 secret。`config.read()` 返回 revision、公开 values 和已填写字段名 configured。PUT 内调用 `await config.update(input.revision, patch)`，冲突重读后再提交。`secrets.get(key)` 仅供服务端使用 |

TypeScript 项目可从 `@mothership/console-sdk/server` 和 `@mothership/console-sdk/web` 分别导入类型 Activate 和 Register。使用 `import type`，确保不会打包第二个运行时。

平台要求 `extension.read`。PUT 还需 `extension.configure`，页签还需 `knowledge.read`。条目上的 requires 可增加必须同时具备的平台动作。平台会拒绝未知动作和要求资源 ACL 的动作。SDK 1.0 的普通操作只管理本包逻辑，涉及既有业务资源的新读写需要主线提供受控接口。

调试时检查 `GET /api/console-extensions/catalog` 和 `/api/v1/extensions/:id/operations/:operation`。前者返回允许的贡献和 generation。后者使用 `X-Mothership-Generation`，写入还校验 Origin。优先从 SDK 调用，避免遗漏账号绑定。确认密钥只进入 PUT 请求，不出现在状态响应或管理列表。

## 目录和知识库策略

[企业清单](../../examples/console-extensions/enterprise/manifest.json) 用 `directory:true` 开启来源，`knowledgePolicy:true` 允许知识库选用其组或部门。目录包不声明在线 config。管理员在扩展页导入完整快照，示例如下。替换账号、组织、过期时间和修订。每次全量覆盖，漏掉的关系会被移除。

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

1. 在「扩展资源」创建报表模板并发布 v1，模板写 `v1 {period}`。给测试成员授权，创建选择此版本的 Agent 并发布。
2. 将模板改为 `v2 {period}`，发布 v2。工作台直接运行和普通对话应返回 v2，原 Agent 仍返回 v1。更新依赖并重新发布 Agent 后才使用 v2。
3. 关闭普通对话加载，不应影响合法的固定依赖。撤销 ACL、停用包、修改协议或跨类型调用应被拒绝。用不支持该协议的旧客户端确认仍能使用无关资源。

## 品牌字段与发布检查

名称必填，最长 64 字符。title、loginHeading 最长 96 字符，loginCopy 最长 240 字符。preset 选 forest、ocean 或 plum，或单独指定 primary 为六位十六进制色值。logo、favicon 为 PNG data URL，各不超过 64 KiB 和 1024×1024，loginBackground 不超过 512 KiB 和 4096×4096。所有字段登录前可见。

上线前检查未登录 401、无权直调 403、参数错误 422、升级后旧代次 409、停用重启后 404。保留一份已验证的旧包和旧配置备份。用 `sdk:"^2.0.0"` 在 1.0.0 SDK 上打包应显示不兼容。核对接口变动后更新入口、范围和包版本，再做完整回归。主线允许破坏性升级，不承诺同时运行多代 SDK。
