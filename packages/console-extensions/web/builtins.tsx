import { Badge, Tag } from "antd";
import { LockOutlined, SettingOutlined } from "@mothership/ui";
import type { Builtin } from "../contracts";
const labels: Record<string, [string, string]> = {
  identity: ["身份与会话", "账号登录、会话验证和退出"],
  "organization-management": ["组织与成员", "用户、邀请、组织和访问管理"],
  cloud: ["云端工作台", "分配实例并管理云端工作台连接"],
  local: ["本地工作台", "通过本地启动器连接成员设备上的工作台"],
  scheduler: ["调度中心", "管理内置模块与企业扩展的定时任务和执行记录"],
  models: ["模型网关", "管理模型接入、额度和用量"],
  skills: ["Skill", "管理技能版本、交付与授权"],
  mcp: ["MCP", "托管企业工具与服务"],
  knowledge: ["知识库", "管理知识库内容与访问范围"],
  "knowledge-native": ["原生知识库接入", "为工作台提供知识检索"],
  "console-extensions": ["控制台扩展", "安装企业扩展，管理激活与恢复"],
  "extension-resources": ["扩展资源服务", "为插件声明的资源提供版本、授权与调用能力"],
  agents: ["定制 Agent", "发布 Agent 并管理固定资源依赖"],
  dsh: ["DSH 集成", "连接原生工作台与控制台"],
  plugins: ["DSH 插件中心", "审核、发布和授权工作台插件"],
};
/** Prefer the host key as a fallback when a newer module is present. */
export function builtinName(key: string) {
  return labels[key]?.[0] ?? key;
}
/** Read-only inventory. Conditional modules are switched at deployment time. */
export function BuiltinRow({ item }: { item: Builtin }) {
  const { key, conditional, configured } = item;
  return (
    <article className="console-ext-row">
      <div className="console-ext-icon">{conditional ? <SettingOutlined /> : <LockOutlined />}</div>
      <div className="console-ext-copy">
        <strong>{builtinName(key)}</strong>
        <small>{key}</small>
        <div>{labels[key]?.[1]}</div>
        {conditional && (
          <small>
            {key === "cloud"
              ? "由沙盒集群配置控制"
              : key === "local"
                ? "由本地工作台发布目录和域名配置控制"
                : key === "scheduler" ? "由调度中心部署开关控制" : "由知识库服务配置控制"}
          </small>
        )}
      </div>
      <div className="console-ext-ops">
        <Badge status={configured ? "success" : "default"} text={configured ? "运行中" : "未配置"} />
        <Tag>{conditional ? "由部署配置控制" : "系统必需"}</Tag>
      </div>
    </article>
  );
}
