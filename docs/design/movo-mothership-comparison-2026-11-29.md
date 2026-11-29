# MOVO 与 Mothership 功能对比和借鉴建议

日期：2026-11-29。状态：调研结论与待评审建议，不代表 Mothership 已实现或已排期。

对比基线：MOVO 本地 main 为 **2f685b5**，Mothership 本地 main 为 **0a419cd**。以这两个版本的前端入口、HTTP 路由、服务实现、DSH 装配及相关测试用例交叉核对；MOVO 本机 Web 与管理端已打开，页面检查限于未登录入口。本次没有执行模型调用、知识索引或付费搜索，也没有重跑两边的完整测试，因而下文的“已实现”指源码中存在完整实现路径，不等同于本次已完成生产验收。证据链接见文末。

## 1 主要结论

**MOVO 更接近面向员工的办公 Agent 产品；Mothership 更接近原生 DSH 的企业控制层。最值得借鉴的是把企业能力变成可发现、可用、可交付的业务流程，同时保留 Mothership 现有的运行与权限边界。**

具体有四个判断：

1. **MOVO 的主要增量在知识和交付。** 企业与个人知识、文档解析、结构化材料引用、证据回查、报告和表格等文件交付，有前端、后端和运行时配套。Mothership 已能通过 DSH 和 MCP 做相关任务，但缺少同等的平台产品闭环。
2. **Mothership 的资源治理已经具备基础。** 完整 Skill 包、不可变版本、独立组织授权、Agent 固定依赖、依赖变更影响、托管 MCP、个人共享费用预算都已落地。不能把这些再列作“需要从 MOVO 补齐”的能力。
3. **两者都复用 DSH，但承担的产品责任不同。** MOVO 自建 Vue 对话与交付界面，通过 Runtime Host 接入 DSH；Mothership 使用原生 DSH Web 与引擎，在外侧提供控制台、工作台代理和企业资源同步。照搬 MOVO 的界面会显著扩大 Mothership 的维护范围。
4. **优先做三件事：可用性与上手引导、企业知识查询闭环、可验证的办公 Skill。** 可视化工作流、多人共同操作会话和独立桌面客户端放在后面。[M01] [H01] [H02] [H03]

## 2 两个平台的结构与定位

| 方面 | MOVO 当前实现 | Mothership 当前实现 | 对借鉴的影响 |
| --- | --- | --- | --- |
| 员工主入口 | 自建用户 Web，包含对话、知识、Skills、Tools、插件和任务入口 | 控制台的“我的工作台”进入原生 DSH Web | 优先借鉴入口、状态与能力服务；会话界面继续沿用 DSH |
| 管理端 | 独立管理 Web，覆盖用户目录、模型、知识、能力、审计与部署状态 | 统一控制台，区分系统资源、组织与访问、运行资源和个人范围 | 借鉴任务导向的组织方式，不必复制其导航层级 |
| 后端 | Chat API、Admin API、Document API/Worker、DSH Runtime Host 等分工 | Bun workspace，功能包显式装配；DSH、LiteLLM、Cluster 独立运行 | 保持包边界，不因为 MOVO 服务较多就拆微服务 |
| 数据与检索 | MongoDB、Redis、Weaviate，加文件与运行时持久卷 | PostgreSQL、LiteLLM 独立数据库、工作台与制品存储，Cluster 自有存储 | 增加知识服务并不要求更换主数据库 |
| 执行隔离 | 有 sandbox-manager、隔离脚本容器、插件运行容器、执行许可和持久个人目录 | OpenSandbox Cluster 的池、节点、租期与实例管理，工作台/工具用途隔离 | MOVO 并非没有沙盒；借鉴其任务级状态与就绪检查即可 |
| 本地开发环境 | Browser Agent、Code Agent 依赖单独发行的 MOVO Desktop | DSH 工作台已提供服务端文件、终端及代码执行环境 | 两者的“Code”运行位置不同，不能直接比较成“有/没有代码能力” |

MOVO 的租户 main_id、部门和岗位，也不应直接映射为 Mothership 的组织。Mothership 已明确：资源属于系统，账号跨组织共享预算，成员与工作台按组织归属；新增部门或岗位时应建立在这个模型上。[M01] [M12] [M18] [H01] [H04]

## 3 功能能力对照

表中“原生可用”表示依赖 DSH 自带能力，并非 Mothership 控制台已有对应管理模块；“扩展接口”表示公共仓库预留集成点，不能算作默认启用的完整产品能力。

### 3.1 员工与业务能力

| 能力 | MOVO | Mothership | 判断 |
| --- | --- | --- | --- |
| 对话、规划、工具调用与子 Agent | DSH 引擎配合自建对话和执行过程界面 | 原生 DSH Web 与执行引擎 | 共同底座，不能算 MOVO 独有优势 |
| 场景入口与快捷任务 | 内容生成、外部搜索、内部知识、连接系统等入口与快捷配置 | 主要通过工作台、DSH 预设和已发布 Agent 进入任务 | 可借鉴“按工作目标找能力”的入口 |
| 企业知识管理 | 上传、目录、解析、索引、预览、检索及外部知识源配置 | 没有独立知识模块；可经 MCP 接入知识服务 | MOVO 是明显的产品差异点 |
| 个人知识与分享 | 个人资料、目录、授权分享、替换、重新学习等路径 | 工作台个人文件与个人 MCP 可用，未形成知识管理产品 | 有需求时再增加个人知识管理 |
| 指定材料与引用回查 | 输入框结构化引用文档/目录，发送与读取时复核权限和版本；有证据抽屉 | 原生文件上下文和 MCP 工具结果可用，缺少统一企业材料协议 | 应优先学习权限与证据契约 |
| 外部搜索与多轮研究 | 搜索提供方配置、多轮查询、证据归集和研究进度 | 可由 DSH、Skill 或 MCP 组合，控制层不提供统一研究产品 | 先补可配置的搜索能力，再考虑专用流程 |
| 文档、表格与演示交付 | PDF/Office 解析与预览，文稿、表格、PPTX、PDF 等产物处理；有专用文件卡片 | DSH 文件生成/下载与 Skill 脚本可用，缺少 MOVO 式办公交付配套 | 借鉴正式产物、预览与来源关联 |
| 视觉与图像生成 | 专门的视觉、图像模型配置及图像能力 | 模型有图像能力标识，实际体验依赖 DSH 与上游；无独立图像产品流水线 | 不应为了配置项数量立即扩展模型网关 |
| 定时任务 | 一次、每日、每周；时区、固定会话/每次新会话、运行记录与恢复调度 | DSH 有原生自动化入口；控制层没有对应的组织级任务治理 | 差异在平台管理和执行约束，不是能否定时 |
| 会话协作 | 服务端会话分享、同租户加入、参与者与实时事件；桌面 Code 有单独快照分享 | 工作台网关以本人归属为核心，控制层没有跨成员会话协作 | 可借鉴分享，但应先做只读结果分享 |

依据：[M01] [M02] [M04] [M05] [M14] [M15] [M20] [H01] [H05]

### 3.2 资源与治理能力

| 能力 | MOVO | Mothership | 判断 |
| --- | --- | --- | --- |
| 模型中心 | 供应商、配置分组、实例及 chat/vision/embedding/rerank/image 等用途；平台适配各类模型请求 | 系统级 LiteLLM 网关，OpenAI 兼容/Anthropic 两种协议，候选测试后启用 | 学习用途区分与诊断，不必自研 token 转发 |
| 预算与统计 | 企业/员工 Token 分派，小时/日/月周期、时区和额外额度；与版本/自带模型策略相关 | 平台账号跨组织共享费用预算，自然月、批量调整、重置、暂停，组织/模型/账号聚合 | 两种计量模型不同，保留 Mothership 现有费用预算语义 |
| 组织与人员 | 租户、部门目录、岗位角色、成员关系和导入预览 | 平台账号、多组织成员、系统管理员/组织管理员/成员，邀请与工作台联动 | 大型组织可借鉴岗位与批量导入 |
| Skill 包与版本 | ZIP 安装、发布、历史版本、个人/组织范围 | 完整目录/ZIP、字节制品、差异与预览、不可变版本、发布和下架 | Mothership 已具备，不需要重复建设 |
| Skill 编辑与复用 | 业务流程/写作风格编辑、AI 辅助生成步骤，个人分享与升级通知 | 原始 Skill 包为主；Agent 组合指令与多选依赖 | 学习业务编辑与分发体验，保留原生包作为交付格式 |
| Skill 环境 | 识别 Python/Node/系统包依赖，环境准备、状态、重试及构建记录 | 制品完整性与原子安装已有，通用依赖准备/执行验证尚不是平台能力 | 很值得借鉴，直接影响“上传后能不能用” |
| HTTP/MCP 工具 | 企业和个人 Tools，HTTP/MCP 配置、测试及能力接入 | HTTP/stdio MCP 配置、测试、工具快照、加密凭据、平台代理与 stdio 托管 | 优先补真实连接器，不另建一套工具体系 |
| 原生 DSH 插件 | 组织/个人安装、预检、兼容性评估、能力发现、隔离与插件 UI 代理 | 个人接入保留原生行为，系统侧集中维护 Skill/MCP/Agent | 中后期可考虑受管插件目录 |
| 资源依赖与授权 | 运行时编译个人权限与能力配置，支持产品扩展策略 | 系统独立授权、不可变版本、Agent 依赖固定、影响分析、撤权即时校验 | Mothership 这条治理主线应继续保持 |
| 审计与执行可见性 | 管理操作/Agent 执行审计、查询与导出，执行过程和证据视图 | 模型审计与系统资源操作历史已有，尚无同等范围的统一审计中心 | 借鉴统一查询与排障，不必统一各领域业务表 |
| 安装与运维 | Setup 向导、服务健康与版本差异、诊断复制、备份恢复及离线包流程 | 初始化 CLI、部署配置、资源/工作台诊断、持久化验证和运维文档 | 补统一上手与部署就绪视图，复用现有命令 |

依据：[M03] [M06] [M07] [M08] [M09] [M10] [M11] [M12] [M16] [M17] [M19] [H02] [H03] [H06]

## 4 MOVO 最值得理解的产品设计

### 4.1 知识能力从“上传文件”延伸到“使用证据”

MOVO 将文档管理、解析与索引分开，有上传、解析和索引状态；检索实现包含向量/混合检索、标识符匹配、可选重排与最终片段选择。输入框里的材料引用不是靠模型猜文件名，而是结构化对象，包含可信文档身份和版本信息。

更值得借鉴的是引用链：选择材料后重新验权；每次读取仍重新验权；文档版本变化不能悄悄读成另一个版本；长文档按游标继续读；答案证据能回到具体来源。这样既支持问答，也支持“请比较这几份资料后写报告”，不必强制每个带材料的请求都进入同一种 RAG 模式。[M04] [M05]

**Mothership 的落点：** 先通过受管 MCP 接入一个知识服务，形成“检索 → 按文档 ID 读原文 → 返回来源”的最小闭环。等上传、目录、权限和引用体验确实成为主要需求，再决定是否建设独立知识包与索引服务。仅把检索结果塞进提示词，不足以达到这个体验。

### 4.2 将办公任务的产物作为正式交付对象

MOVO 有表格、文稿、演示和图像等能力目录，也有文件预览、产物列表、证据抽屉和相应后端。产物不只是一段回答中的链接，而能带上文件类型、归属会话、预览与来源信息。

**Mothership 的落点：** 先提供经过验证的办公 Skill 和可信产物 MCP，继续使用原生 DSH 的文件交付。只为 DSH 明确缺少的能力增加适配。PPT 编辑器、通用图片画布和专用文档工作台是独立产品投入，不适合一次性照搬。[M03] [M20]

### 4.3 不把“包上传成功”当成“能力可执行”

MOVO 识别 requirements.txt、package.json、apt-packages.txt 等依赖，并展示环境准备状态、失败原因与重试入口；还有按制品摘要查询环境的实现。内部能力在编译配置时核对配置条件，执行时再检查当前依赖。

Mothership 当前已经核验 Skill 字节、摘要、路径和安装完整性，但这解决的是分发可信，不保证所需二进制、Python 包、外部服务或网络条件已经满足。两种检查需要分开呈现。[M08] [M09] [H02]

**值得直接学习的状态模型：** 未配置、准备中、已就绪、准备失败、当前不可达、权限不足。不要都显示“已启用”，也不要因为一次网络失败就改写已发布资源版本。候选连接测试、发布状态和本次运行就绪状态应是不同维度。

### 4.4 让普通员工按场景选择，而不是先学习资源类型

MOVO 首页按内容生成、搜索、知识和连接系统划分入口；业务 Skill 能配置步骤和写作风格，并支持发布、反馈、分享与更新提醒。这比要求用户先理解 Skill、MCP、Agent 之间的关系更容易进入实际工作。

Mothership 可以在“我的工作台”增加“常用企业助手”和明确的用途、示例输入、可生成文件、可用状态。入口应启动原生 DSH 的对应预设，复用系统资源授权；它不是第二套会话界面。管理员仍使用现有专业资源管理页，不必把同一套复杂配置暴露给员工。[M02] [M06] [M07] [H01]

### 4.5 可视化业务步骤保留 DSH 作为执行底座

MOVO 的流程节点会映射为知识检索、读材料、调用工具、生成内容、检查与导出等能力，编译器核对节点和工具绑定，再生成声明式 DSH Skill 内容。映射模块明确不执行图。

因此，这更适合作为“让业务人员编写可复用任务”的设计参考，不能据此认为已经有通用 DAG 的事务、严格分支、节点级持久断点、补偿或重放语义。Mothership 可以先做少量参数化业务模板，最终仍产出原生 Skill 包或 Agent 配置；确定需要结构化业务编排后，再设计编辑器。[M06]

### 4.6 审计与诊断围绕具体失败回答问题

MOVO 统一查询管理操作和 Agent 执行记录，提供导出；部署视图区分运行状态、健康状态和版本不匹配，支持复制诊断。执行界面也区分“任务失败”和“中间尝试失败后最终完成”。

Mothership 可以在现有领域事件之上增加统一查询：哪个账号、哪个组织、哪个工作台、哪个资源版本、什么操作、什么结果、对应请求或会话是什么。现有资源发布历史和模型审计要复用，不应另外写入第二套互相矛盾的事实。[M16] [M17] [H02] [H03]

## 5 必须保留的边界和需要纠正的直觉

### 5.1 不重做 Mothership 已有的资源治理

当前 Mothership 的系统资源已经覆盖：

- 配置保存、发布与组织授权分开，默认无授权。
- 不可变版本、历史查看、复制为草稿、丢弃候选和更新说明。
- Agent 发布固定具体 Skill/MCP 版本，依赖升级须明确确认。
- 收窄授权、停用、下架时分析引用与实际失权组织。
- 托管 MCP 的凭据保护、候选测试、工具快照、运行代理与会话回收。
- 原生 DSH 的普通预设与定制 Agent 使用不同企业资源作用域。

这里的重点是把治理结果解释给员工并补运行检查，而不是换一套资源发布系统。[H02]

### 5.2 不用岗位模型替换跨组织账号预算

MOVO 有部门、岗位和五类能力权限，以及时效性的用户覆盖规则；模型与知识等更细权限还涉及扩展策略。Mothership 可以增加组织内的岗位或用户组，但不能由此把模型资源降为组织级，也不能让同一个账号在不同组织重复领取平台预算。

若增加能力组，建议最终权限取成员状态、组织授权、角色/用户组限制、资源版本状态和运行时条件的交集；Agent 引用不能自动扩大其依赖权限。费用继续归到现有平台账号。[M12] [H01] [H03]

### 5.3 不将“有审批模块”写成“默认强制审批”

MOVO 的一次性审批票据、挂起恢复和动作回执等设施值得研究；但当前企业策略明确跳过 HTTP/MCP 的逐次审批，脚本执行策略也返回不要求逐次审批，浏览器等部分内部能力同样有例外。

所以，本次不能给 MOVO 下“危险操作默认全审批”的结论，也不建议照搬其当前例外名单。Mothership 若补企业工具风险策略，应从真实业务动作的读取、写入、提交、删除语义出发；原生 DSH 的用户确认不能自动等同于企业合规审批，审批设施也不能替代服务端验权。[M13]

### 5.4 不将社区版扩展接口当成完整企业 ACL

MOVO 默认 community 扩展并未配置 knowledge_access_policy 等产品策略；知识引用说明中关于文档、目录、部门和岗位的细粒度策略，包含由 AskAI 产品扩展实现的部分。公共源码中的接入点存在，不等于默认社区版已经完成相同授权矩阵。

社区版关闭商业计费与成员数量限制，也不等于代码中没有员工 Token 额度校验：对话入口仍调用额度检查。Mothership 比较预算能力时，应分别看商业版本设置、自带模型策略、员工配额和实际执行入口。[M11] [M12]

### 5.5 共享会话与共享工作台是两件事

MOVO 的服务端会话有同租户参与者、链接有效期与撤销机制；其独立快照 API 当前限定桌面 Code 会话，不能描述成所有 Web 会话均具备通用快照分享。

Mothership 的沙盒里有个人文件、第三方配置和运行凭据。直接让另一个成员复用工作台会话或 relay 凭据，不能作为会话协作的捷径。建议先做可撤销、有限期、重新验权的只读结果或文件分享；若以后引入共同操作，再明确执行身份、费用归属、工具权限交集和并发输入规则。[M14] [H05]

### 5.6 不把模型适配和桌面开发升级成当前目标

Mothership 已有 LiteLLM 的预算、系统探针、双协议和用量链路。MOVO 自己的模型网关适配可用于理解能力需求，不构成替换 LiteLLM 的充分理由。是否更换应另外以协议覆盖、计费准确性、维护成本和真实吞吐测试评估。

MOVO Desktop 是独立专有软件，本仓库提供的是服务端及 Web 与桌面的对接部分；不能把看到桥接代码等同于已经拿到可复用的完整桌面客户端。[M01] [M10] [H03]

### 5.7 学习设计时也核对代码复用条件

MOVO 仓库的 Community License 在 Apache 2.0 基础上另列多租户 SaaS、前端品牌和 OEM/白标平台销售的授权条件。Mothership 不能按“两个项目都写了 Apache”就假设可无条件搬入代码。

本报告的落点是自主实现产品模式与接口设计；若后续需要直接使用 MOVO 源码，应先按拟使用方式确认相应授权条件。[M21]

## 6 借鉴优先级

下面是产品与工程优先级建议，不是开发排期。“工作量”是相对范围判断，不是工期承诺。

| 优先级 | 建议 | 最小落地方式 | 相对工作量 |
| --- | --- | --- | --- |
| P0 | 上手引导与当前可用诊断 | 汇总账号、组织、工作台、模型验证、预算与资源同步状态，提供明确下一步 | 小到中 |
| P0 | 企业知识查询闭环 | 先接一个受管知识 MCP，统一检索、原文读取、来源与权限校验 | 中；完整自建索引平台为大 |
| P0 | 办公 Skill 与运行环境体检 | 做少量正式可用模板，声明依赖、验证执行、提供失败原因；复用现有版本与授权 | 中 |
| P1 | 资源发现、使用反馈与更新提示 | 员工查看可用助手和用途；管理员关联到准确资源版本处理反馈 | 中 |
| P1 | 统一审计与部署诊断 | 聚合既有领域事件；展示版本、健康与依赖问题；提供脱敏诊断 | 中 |
| P1 | 大型组织的成员导入与用户组 | 先提供导入预览、变更确认和组织内用户组，再按需求引入岗位能力矩阵 | 中到大 |
| P2 | 自动化治理 | 先评估 DSH 公开接口，补执行时验权、额度、工作台期限和运行记录 | 中到大 |
| P2 | 只读结果分享，再评估多人会话 | 新的受控分享资源，避免暴露原生工作台访问凭据 | 中；多人共同操作为大 |
| P2 | 业务流程编辑器与受管插件目录 | 需求明确后分别建设，继续以原生 Skill/DSH 插件契约交付 | 大 |
| P2 | 离线交付产品化 | 固定镜像与制品、导入预检、成套备份恢复和版本诊断 | 中到大，取决于交付场景 |

**暂不建议作为本轮目标：** 自建对话 UI、替换 LiteLLM、独立桌面客户端、同时引入整套 MongoDB/Redis/Weaviate 技术栈、通用工作流平台。

## 7 三项优先建议的具体做法

### 7.1 从员工能进入第一个可用任务开始

在现有“我的工作台”展示四类事实：

| 检查项 | 应显示的事实 | 用户下一步 |
| --- | --- | --- |
| 身份与归属 | 当前组织、成员是否有效、是否已分配工作台 | 选择组织、接受邀请或联系管理员 |
| 工作台 | 未分配、启动中、已就绪、已停止、已到期、故障及资源同步情况 | 进入工作台或查看对应处理入口 |
| 模型与预算 | 当前组织是否有可用模型、当前账号是否暂停、剩余额度 | 测试/启用/授权模型，或调整账号预算 |
| 企业能力 | 可用 Agent、资源依赖、知识或外部服务配置状态 | 启动对应预设、看使用说明或重试检查 |

装配层聚合 identity、sandboxes、models、publications 等包的公开接口，页面复用当前主题和工作抽屉。配置状态与瞬时运行状态分别表达，不让“模型列表为空”承担所有错误解释。

**验收：** 新成员不用阅读部署文档就能知道为什么尚不能工作；管理员能定位到缺少授权、未配置预算、实例未就绪或依赖未同步；平台页仍不依赖顶部组织切换。

### 7.2 先接知识服务，再决定知识平台的体量

第一步通过现有 HTTP MCP 接入外部或已有企业知识系统，至少提供搜索、按稳定文档 ID 读取原文、返回来源与版本的工具。可信用户和组织上下文需要由平台传递，不能信任模型自行填写的身份参数。现有 MCP 资源授权只决定连接器是否可用，不等于知识文档 ACL；如果上游只使用一套共享静态凭据，第一阶段只能承诺共同可见的资料。要做到按人过滤，需额外实现平台到知识服务的可信身份委托，并在检索、原文读取和下载三个环节统一验权。

第二步验证实际任务：依据制度回答并引用、比较多份指定材料、根据材料生成报告。对长原文提供分页，对删除、撤权和版本变更明确返回失败；引用显示来源名称、定位信息和可信版本。

只有在资料上传、目录治理、解析质量或大规模索引确实需要平台直接维护时，才增加独立知识领域。解析、检索可以是专门基础服务，资料与组织权限仍由控制层业务负责，不写入 Cluster。

**验收：** 相同问题在不同授权用户下不会泄漏资料；搜索和引用后的原文读取都验权；引用能回到实际材料；没有证据时明确说明；不得把旧版本答案伪装成当前文档结论。

### 7.3 用可验证模板证明办公能力

先做少量完整场景，例如带出处的制度问答、会议纪要导出 DOCX、Excel 对账或汇总；每个模板说明输入、输出、依赖与不适用情况，最终发布为现有 Skill 包/定制 Agent。

环境检查将“可下载”与“可执行”分开。Python 包、系统二进制、模板字体和外部服务都应有验证结果；依赖准备使用批准的镜像或受控工具沙盒。不能在上传 Skill 时直接执行包里的任意安装命令，也不能把包管理与工作台规则塞入 Cluster。

保留现有的版本摘要和依赖固定。后续更新提示说明变化及受影响的 Agent，用户反馈绑定具体执行与资源版本。Mothership 已有更新说明、历史版本和依赖升级对比，应复用这些能力。

**验收：** 在干净的受控环境能生成可打开的真实文件；缺依赖时能指出具体原因；更新 Skill 不改变已发布 Agent 的固定依赖；既有用户文件与个人配置不被覆盖。

## 8 建议推进顺序

**第一阶段：让现有底座容易用。** 补上手检查、资源可用诊断和少量办公模板；通过一个受管知识 MCP 完成真实业务试用。观察完成率、首次成功所需步骤、常见依赖失败和文件交付质量。

**第二阶段：把团队使用管起来。** 根据试用反馈增加资源发现、版本化反馈、统一审计、目录导入和必要的用户组。已有预算、发布、授权与工作台生命周期保持统一语义。

**第三阶段：为明确场景增加产品深度。** 再选择自建知识管理、自动化治理、只读分享、可视化业务编排或受管插件中的具体方向。每个方向单独评估 DSH 公开接口、维护成本和权限边界，不打包成一次“大平台重构”。

如果近期只选一个方向，建议选 **“一个能引用企业资料并交付真实文件的办公任务”**，把知识、Skill、模型预算与 DSH 串成用户能感知的成果；同时补足它所需的诊断。这个方向最能检验 Mothership 在现有治理底座上还缺什么。

## 9 证据索引

以下链接对应本次读取的本地文件；版本以开头的提交快照为准。

| 编号 | 主要证据 | 支持内容 |
| --- | --- | --- |
| M01 | [MOVO 项目说明与版本边界][M01] | 产品范围、社区版与桌面版、运行结构 |
| M02 | [MOVO 用户入口][M02]、[管理端路由](/Users/liyuan/Work/movo/apps/admin-web/src/router/routes.ts:20) | 真实入口与页面范围 |
| M03 | [内置能力目录][M03]、[执行服务](/Users/liyuan/Work/movo/services/chat-api/app/enterprise_capabilities/runtime/service.py:13) | 文档、知识、研究、内容、图像、脚本等能力注册与执行 |
| M04 | [知识材料引用说明][M04]、[引用准入](/Users/liyuan/Work/movo/services/chat-api/app/knowledge_references/admission.py:8) | 结构化材料、身份、版本与读取边界 |
| M05 | [知识检索服务][M05]、[文档管理](/Users/liyuan/Work/movo/services/admin-api/app/api/routes/knowledge_documents.py:41) | 检索、重排、上传、解析与索引状态 |
| M06 | [Skill 流程编译][M06]、[节点映射](/Users/liyuan/Work/movo/services/chat-api/app/enterprise_capabilities/runtime/workflow_mapping.py:1) | 业务流程是声明式 DSH Skill，不是通用图执行器 |
| M07 | [Skill 发布与更新分发][M07]、[个人直接分享](/Users/liyuan/Work/movo/services/chat-api/app/services/skill_sharing/direct_service.py:21) | 不可变分享快照、更新通知、本地修改覆盖确认 |
| M08 | [Skill 环境就绪检查][M08]、[管理端就绪状态](/Users/liyuan/Work/movo/services/admin-api/app/services/skill_readiness.py:1) | 包依赖、准备、状态与重试 |
| M09 | [内置能力可用性][M09]、[插件安装预检](/Users/liyuan/Work/movo/services/chat-api/app/dsh_runtime/plugin_management/preflight.py:1) | 配置/执行检查、插件能力与兼容性治理 |
| M10 | [模型网关][M10]、[模型中心](/Users/liyuan/Work/movo/services/admin-api/app/api/routes/models.py:131) | 模型实例、能力用途、消息及流式适配 |
| M11 | [Token 配额策略][M11]、[对话入口检查](/Users/liyuan/Work/movo/services/chat-api/app/api/endpoints/dsh_chat.py:207) | 周期配额及实际准入；不把商业计费开关等同配额开关 |
| M12 | [员工岗位能力策略][M12]、[社区产品扩展](/Users/liyuan/Work/movo/services/chat-api/app/product/extensions.py:24) | 岗位/个人覆盖与细权限扩展点 |
| M13 | [企业逐次审批例外][M13]、[脚本审批策略](/Users/liyuan/Work/movo/services/chat-api/app/execution_isolation/script_approval_policy.py:1) | 当前免逐次审批的实际范围 |
| M14 | [服务端会话分享][M14]、[桌面 Code 快照限定](/Users/liyuan/Work/movo/services/chat-api/app/api/endpoints/session_snapshots.py:32) | 分享角色、租户边界、撤销、快照适用范围 |
| M15 | [定时任务调度][M15]、[任务配置](/Users/liyuan/Work/movo/services/chat-api/app/scheduled_tasks/models.py:9) | 一次/每日/每周、执行目标及恢复 |
| M16 | [统一审计查询][M16]、[审计 API](/Users/liyuan/Work/movo/services/admin-api/app/api/routes/system_audit.py:21) | 管理/Agent 记录、筛选与导出 |
| M17 | [初始化与依赖探测][M17]、[部署诊断显示](/Users/liyuan/Work/movo/apps/admin-web/src/views/deployment-status/deploymentStatusView.ts:1) | Setup、健康、版本差异与诊断 |
| M18 | [个人服务端文件空间][M18]、[执行隔离路由](/Users/liyuan/Work/movo/services/chat-api/app/execution_isolation/routing.py:1) | 用户持久目录、任务/插件容器及文件输出 |
| M19 | [备份恢复实现][M19]、[部门导入预览](/Users/liyuan/Work/movo/services/admin-api/app/api/routes/directory_import.py:36) | 成套运维流程与批量导入设计 |
| M20 | [产物证据抽屉][M20]、[文件预览 API](/Users/liyuan/Work/movo/services/chat-api/app/api/endpoints/chat_file_preview.py:76) | 来源回查与按会话授权的文件预览 |
| M21 | [MOVO Community License][M21] | 代码复用时的附加授权条件 |
| H01 | [Mothership 当前架构][H01] | 平台/组织/个人范围、包与基础服务职责 |
| H02 | [Mothership 系统资源][H02] | 完整包、独立授权、版本、影响分析、MCP 与 Agent |
| H03 | [Mothership 模型网关][H03] | 费用预算、受限凭据、系统探针和统计语义 |
| H04 | [Mothership 工作台存储][H04] | 数据挂载、租期、成员归属和清理边界 |
| H05 | [Mothership 工作台网关][H05]、[DSH 集成说明](/Users/liyuan/Work/mothership/packages/dsh-integration/README.md:1) | 本人工作台访问、原生 DSH 与资源同步 |
| H06 | [Mothership 界面规范][H06]、[当前控制台入口](/Users/liyuan/Work/mothership/app/web/src/main.tsx:47) | 共享主题、抽屉、确认与角色范围导航 |

[M01]: /Users/liyuan/Work/movo/README.md:90
[M02]: /Users/liyuan/Work/movo/apps/user-web/src/App.vue:327
[M03]: /Users/liyuan/Work/movo/services/chat-api/app/enterprise_capabilities/runtime/catalog.py:128
[M04]: /Users/liyuan/Work/movo/services/chat-api/app/knowledge_references/README.md:1
[M05]: /Users/liyuan/Work/movo/services/document-parser/app/services/retrieval_service.py:19
[M06]: /Users/liyuan/Work/movo/services/chat-api/app/dsh_runtime/profile/skills/workflow.py:1
[M07]: /Users/liyuan/Work/movo/services/chat-api/app/services/skill_sharing/distribution.py:25
[M08]: /Users/liyuan/Work/movo/services/chat-api/app/services/skill_packages/readiness.py:1
[M09]: /Users/liyuan/Work/movo/services/chat-api/app/enterprise_capabilities/availability/service.py:1
[M10]: /Users/liyuan/Work/movo/services/chat-api/app/dsh_runtime/model_gateway/service.py:1
[M11]: /Users/liyuan/Work/movo/services/chat-api/app/core/quota_policy.py:1
[M12]: /Users/liyuan/Work/movo/services/chat-api/app/governance/position_policy.py:31
[M13]: /Users/liyuan/Work/movo/services/chat-api/app/dsh_runtime/profile/enterprise_approval_policy.py:1
[M14]: /Users/liyuan/Work/movo/services/chat-api/app/api/endpoints/session_shares.py:35
[M15]: /Users/liyuan/Work/movo/services/chat-api/app/scheduled_tasks/scheduler.py:17
[M16]: /Users/liyuan/Work/movo/services/admin-api/app/system_audit/query.py:20
[M17]: /Users/liyuan/Work/movo/services/admin-api/app/api/routes/setup.py:60
[M18]: /Users/liyuan/Work/movo/deploy/PERSONAL_SERVER_SPACE.md:1
[M19]: /Users/liyuan/Work/movo/deploy/cli/backup.sh:1
[M20]: /Users/liyuan/Work/movo/apps/user-web/src/components/execution/EvidenceDrawer.vue:1
[M21]: /Users/liyuan/Work/movo/LICENSE:1
[H01]: /Users/liyuan/Work/mothership/docs/arch/architecture.md:1
[H02]: /Users/liyuan/Work/mothership/docs/arch/system-resources.md:1
[H03]: /Users/liyuan/Work/mothership/docs/arch/model-gateway.md:1
[H04]: /Users/liyuan/Work/mothership/docs/arch/workspace-storage.md:1
[H05]: /Users/liyuan/Work/mothership/app/server/workbench/gateway.ts:25
[H06]: /Users/liyuan/Work/mothership/docs/developer/ui-guidelines.md:1
