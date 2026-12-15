# 成员、角色与资源授权

`identity` 验证会话、账号、组织、成员及加入代次，`authorization` 解析角色与数据范围，资源包提供目标归属、版本、依赖和运行状态。服务端在进程内完成判定。前端使用服务端返回的能力、角色名称和可选角色。

## 六张基础权限表

| 表 | 负责内容 |
| --- | --- |
| `roles` | 角色稳定键、名称与平台或组织作用域 |
| `permissions` | 代码登记的操作、允许的数据范围及是否需要资源授权 |
| `role_permissions` | 每个角色对每项操作的范围，配置通配符在同步时展开 |
| `user_roles` | 账号的平台角色 |
| `member_roles` | 成员在所属组织的角色，成员移出时清除绑定 |
| `resource_grants` | 按资源类型、稳定资源 ID、操作及主体记录允许项，支持资源和主体两个方向查询 |

六张表各有独立主键。角色绑定允许多条，同一操作取最宽范围。现有账号和成员表单每个作用域单选，写入时在锁内替换。邀请保存组织角色键，接受邀请时重新校验并绑定。仅注册邀请不建立组织身份。

## 控制台扩展与企业目录

安装管理、目录快照与版本选择使用 `extension.manage`。卸载还要 `extension.uninstall`，受控重启还要 `extension.restart`。两个动作都按平台授权，默认平台管理员通过角色通配符获得。菜单分组不参与鉴权。

扩展的页面、挂载项、服务端操作分别声明访问范围。默认 `platform` 要求 `extension.read`，PUT 配置写入另需 `extension.configure`。`authenticated` 不要求组织。`organization` 和 `organizationAdmin` 都要求当前账号是目标组织的有效成员；后者另需 `organizationExtension.manage`，默认分配给组织管理员。此动作不授予安装、配置或重启权限。组织上下文由服务端逐次核验，不采信客户端提交的成员或角色。

挂载点的最低平台权限、声明的访问范围和附加动作必须同时满足。知识库详情页签始终要求 `extension.read` 和 `knowledge.read`，即使声明 `authenticated` 或组织范围也不例外。目录和模块下载分别校验当前可用入口；能下载同包的其他入口不代表能访问知识库数据。

扩展资源使用 extensionResource 的 read、write、publish、enable、grant 和 use，使用仍需 ACL。管理自定义资源页时同时检查资源读取、页面读取和页面声明的额外动作。相同约束覆盖按 ID 操作和旧集合接口。页面隐藏不改变既有工作台调用授权。

identity 在 `identity_enterprise_directories` 保存确认的外部映射。authorization 的 `directory_sources` 记录来源和快照有效性，`directory_relations` 关联实际成员及其加入代次。`resource_policies` 保存知识库附加条件，`directory_policy_events` 记录预览和确认。操作要求 knowledge.read、knowledge.grant 和 extension.bindPolicy。账号停用、移出后再加入均不能沿用旧映射。

## 配置和判定

[角色配置](../../packages/authorization/config/roles.yaml)随部署生效。[操作目录](../../packages/authorization/src/permissions.ts)规定可用动作和范围。系统管理员 `platform_admin` 默认使用全局通配符，组织管理员 `admin` 管理本组织，普通成员 `member` 可查看、启动和打开自己的云工作台。普通成员不能停止、重启、重试或删除云工作台。打开工作台和管理本地设备始终要求本人身份。

例如要让组织管理员能分配只读审计员，可在 `roles` 列表中追加以下配置。

```yaml
  - key: auditor
    name: 只读审计员
    scope: organization
    permissions:
      - { key: member.read, scope: organization }
      - { key: workspace.read, scope: organization }
```

- `all` 覆盖平台，`organization` 要求当前组织的有效成员身份，`self` 进一步要求本人。目标 ID 不能替代主体所属组织。授权范围按动作计算，未授予即拒绝。
- 分配角色要具备对应操作权限，并覆盖目标角色的每一项权限和范围。没有角色分配权限的邀请者最多可邀请默认普通成员，仍须满足覆盖检查。移出成员时一并删除工作台还需 `workspace.delete`。
- `can`、`requirePermission` 和 `canMany` 共用操作和归属规则。通过 `accessScope` 可获取范围及 ACL 要求。`capabilities` 生成浏览器可用能力和角色选项。资源使用还要叠加下节的 ACL 条件。
- 映射同步到 PostgreSQL。服务端依据有效身份查询当前绑定和映射，跨请求不缓存授权结果。旧会话后续请求也受新配置约束。平台身份仍可按配置管理停用组织，成员访问要求组织有效。

## 资源使用权

模型、Skill、MCP、Agent、知识库、企业插件及扩展资源使用相同的 `use` 授权。先验证有效成员、工作台归属与该类资源的使用权限，再核验资源 ACL、启停状态及所需的精确版本。管理操作各自检查权限。个人授权无法授予编辑或转授权能力，系统管理员在工作台使用资源也受 ACL 限制。

插件中心直接上传和确认发布均要求平台级 `plugin.read`、`plugin.upload`、`plugin.write` 与 `plugin.publish`。只有上传账号可确认该次预览。服务端在发布事务内复核活动账号权限，直接发布不会扩大授权范围。

| 授权主体 | 命中条件 |
| --- | --- |
| 全部启用组织 | 当前以及将来新增或恢复的启用组织 |
| 指定组织 | 正在使用的工作台属于名单中的组织 |
| 指定用户 | 工作台成员对应的平台账号在名单中，跨组织有效 |
| 指定控制台扩展（仅模型） | 服务端调用来自已授权的运行中安装实例，具备独立预算 |

工作台只对前三种主体取并集，扩展调用只查指定扩展，不借用触发用户或组织的授权，空名单默认拒绝。已绑定目录条件的知识库还要与指定组或部门取交集。来源、摘要、配置修订、有效期、组织和成员代次任意一项失效都拒绝。只有明确解除绑定才退回基础 ACL。成员和角色主体仅预留存储类型。本期无拒绝项、继承或在线角色配置。名单编辑使用独立的组织范围和用户列表。撤销个人授权后，同一用户仍可在已授权组织使用资源。移出组织后该工作台失效，用户在其他组织的个人授权保留。

资源仓储通过 `@mothership/authorization/acl` 的 `grantedTo` 在查询中筛选，`readGrants` 批量读取管理名单，`replaceGrants` 在持有资源修订锁的事务中更新。模型使用独立的授权修订，其他资源沿用资源修订。普通配置保存不覆盖授权。

Agent 和插件按当前用户、组织与每个固定版本取交集。依赖授权不全时管理操作可继续并提示，运行时缺一项即不可用。例如张三在 A、C 都获得了 Agent 的个人授权，依赖知识库只授权给 A，则只能在 A 使用该 Agent。引用它的插件也受同一限制。缺失版本、无效制品等结构错误仍会阻止提交。

撤权后新的受控请求按当前权限判定。既有流、MCP 会话和已安装插件按各自的持续复核或轮询机制生效。已交付的文件和历史会话内容无法远程收回。详见[系统资源](system-resources.md)与[模型网关](model-gateway.md)。
