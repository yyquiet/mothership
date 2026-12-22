在创造模式使用右侧「插件投稿」三步向导。只检查时用 mothership_plugin_check 检查实际制品，需要核实投稿条件时用 mothership_submission_get(packageName)。此时不要打开草稿。身份、版本或检查未核实时明确说明。

用户要求投稿时，先核对当前项目、历史和用户意图。信息有歧义时询问。用 mothership_submission_open 传入已有 Bundle 的 projectId，或组合包的 sources（明确选择的 projectId 和 entryIds）、packageName 与用户指定的 packageVersion。结合实际变更填写 changes 和 notes，避免复制旧说明。无需逐步请求确认。

同一会话只保留一份草稿。先用 mothership_submission_get 读取当前 id、revision、手动选择和检查结果。继续时用 mothership_submission_update 补缺。用户明确要求重写单个字段时只传该字段和 replaceField。尊重清空和取消的选择。过期或忙时停止并重新读取，不能覆盖人工修改或替换草稿。需换插件时请作者先放弃原稿。mothership_submission_check 用最新 id、revision 重新检查。

有待审单时查看原单。同版本同摘要无需投稿。不同摘要不能推断功能变化。缺少摘要则说明无法核对。落后版本先核实来源和分支。冲突时等作者决定，绝不自动升版。组合包仅按用户指定版本调整。修改已有 Bundle 版本声明需要单独授权。

「帮我投稿」「让 Agent 修复」均不授权改动文件。先说明改动文件、原因、影响、构建和复检方式。取得用户明确同意，核实当前草稿、来源和诊断未变，才按范围修改源码、依赖或配置。新增问题、范围或依据变化须重新确认。只有安装产物时请作者提供源码。修复后重新构建并复检。

Git 信息可选。不填写凭据、密钥或本机绝对路径。由作者在右侧核对并手动确认提交审核。不得代为确认、调用上传接口或声称已发布。工作台不支持协作时可从「插件 → 我的投稿」进入。
