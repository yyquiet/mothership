import { Alert, Button, Card, Space, Tag, Typography } from "antd";
import { WorkDrawer } from "@mothership/ui";
import { slotDefinitions, type Candidate, type Installation } from "../contracts";
import { destinations, manifestOf, navigationChanges } from "./management";

/** A reviewed upload includes the same revisions that the server inspected. */
export type Change = { current?: Installation; candidate?: Candidate; file?: File; undo?: boolean };

/** Counts never imply a zero impact when the caller cannot inspect dependencies. */
export function Impact({ item }: { item: Installation }) {
  const i = item.impact;
  return (
    <Space orientation="vertical" size={6} className="ms-full-width">
      {i && (
        <>
          <div>
            资源 {i.resources ?? "未知"}　版本 {i.versions ?? "未知"}　授权 {i.grants ?? "未知"}　Agent 引用{" "}
            {i.references ?? "未知"}
          </div>
          {i.referenceLabels?.map((name, n) => (
            <Typography.Text type="secondary" key={n}>
              {name}
            </Typography.Text>
          ))}
          {(i.resources === null || i.references === null) && (
            <Alert type="warning" showIcon title="无法核实完整影响，请检查权限和服务状态" />
          )}
        </>
      )}
      {!!item.bindings && (
        <Alert
          type="warning"
          showIcon
          title={`关联 ${item.bindings} 个知识库`}
          description="目录来源失效时保留权限限制，受限成员可能失去访问权。"
        />
      )}
      {manifestOf(item)?.appearance && (
        <Typography.Text type="secondary">未启用其他品牌时，停用后控制台和工作台恢复默认外观。</Typography.Text>
      )}
      {!item.bindings && !i && !manifestOf(item)?.appearance && (
        <Typography.Text type="secondary">没有关联的企业资源或目录策略。</Typography.Text>
      )}
    </Space>
  );
}

/** Version history is informational after removal and never offers a deleted package for rollback. */
export function ExtensionDetails({
  item,
  onClose,
  models,
  openSchedules,
  choose,
  disabled,
}: {
  item: Installation;
  models?: React.ReactNode;
  openSchedules?: (installation: string) => void;
  onClose(): void;
  choose: (c: Change) => void;
  disabled: boolean;
}) {
  const manifest = manifestOf(item);
  return (
    <WorkDrawer open title={"扩展详情 · " + item.key} size={580} onClose={onClose} footer={null}>
      <Space orientation="vertical" size={16} className="ms-full-width">
        {item.uninstalled && (
          <Alert
            type="info"
            showIcon
            title="已卸载 · 保留数据"
            description="重新上传可信安装包并通过配置与协议校验后，方可恢复使用。"
          />
        )}
        {item.failure && <Alert type="error" showIcon title="加载诊断" description={item.failure} />}
        <strong>关联资源与影响</strong>
        <Impact item={item} />
        {manifest?.requires.includes("models") && models}
        {manifest?.schedules && <div>
          <strong>定时任务 · {manifest.schedules.length}</strong>
          {openSchedules && <Button type="link" onClick={() => openSchedules(item.id)}>前往调度中心</Button>}
          {manifest.schedules.map(task => <div key={task.key}>{task.title} · 默认 {task.cron}（北京时间）</div>)}
        </div>}
        <strong>{item.running ? "生效入口" : "声明入口（未加载）"}</strong>
        {[...destinations(manifest)].map(([key, location]) => (
          <span key={key}>{location}</span>
        ))}
        {!destinations(manifest).size && <Typography.Text type="secondary">无独立页面或页签</Typography.Text>}
        <strong>版本记录</strong>
        {item.history.map((h) => (
          <Card size="small" key={h.digest}>
            <Space wrap>
              <strong>v{h.manifest.version}</strong>
              {h.digest === item.running && <Tag color="success">当前版本</Tag>}
              {h.digest === item.desired && h.digest !== item.running && <Tag>期望版本</Tag>}
              {!h.available && <Tag>安装包不可用</Tag>}
            </Space>
            <div>
              作者　{h.manifest.author ?? "未提供"}　·　SDK {h.manifest.sdk}
            </div>
            <Typography.Paragraph className="console-ext-break" copyable>
              SHA-256 {h.digest}
            </Typography.Paragraph>
            {!item.uninstalled && h.available && (item.desired !== h.digest || item.failure) && (
              <Button disabled={disabled || !!item.runtimeCleanup} onClick={() => choose({ current: item, candidate: h })}>
                {item.desired === h.digest ? "重试" : "选择"} v{h.manifest.version}
              </Button>
            )}
          </Card>
        ))}
      </Space>
    </WorkDrawer>
  );
}

/** Preview menu and access changes before the server stores or selects a package. */
export function Review({ current, candidate }: Change) {
  const previous = current?.history.find((v) => v.digest === current.running)?.manifest;
  const manifest = candidate?.manifest;
  const reason = candidate ? candidate.restartReason : current?.disableReason;
  const restart = !!reason;
  const changes = navigationChanges(previous, manifest);
  function details(m: NonNullable<typeof manifest>) {
    const audiences = { authenticated: "已登录账号", organization: "当前组织成员",
      organizationAdmin: "当前组织扩展管理员", platform: "平台" };
    const entries = [
      ...m.pages.map(page => ({ ...page, name: (page.area === "work" ? "工作区" : "管理区") + " / " + page.title })),
      ...m.slots.map(slot => ({ ...slot, name: slotDefinitions[slot.at].title + " / " + slot.title })),
      ...m.operations.map(op => ({ ...op, name: op.method + " " + op.key })),
    ];
    return (
      <div>
        <strong>
          {m.key} · {m.version}
        </strong>
        　作者自述 {m.author ?? "未提供"}
        {m.requires.includes("storage") && <div>文件存储：可访问本扩展各版本共用的业务文件。</div>}
        {m.schedules?.map(task => <div key={task.key} className="console-ext-break">
          后台任务：{task.title}（{task.key}）· {task.cron} 北京时间 · {task.timeoutSeconds ?? 600} 秒 ·
          {current?.uninstalled || task.enabled === false ? "默认暂停" : "默认启用"}
        </div>)}
        {m.schedules && <div>任务无需账号在线，可读取本包配置和声明的密钥。已有计划覆盖优先。</div>}
        {entries.map(entry => {
          const access = entry.access ?? "platform";
          const permissions = new Set<string>();
          if (access === "platform") permissions.add("extension.read");
          if ("method" in entry && entry.method === "PUT") permissions.add("extension.configure");
          if ("at" in entry) for (const action of slotDefinitions[entry.at].permissions) permissions.add(action);
          for (const action of entry.requires) permissions.add(action);
          return <div key={`${"at" in entry ? entry.at : "method" in entry ? entry.method : "page"}:${entry.key}`} className="console-ext-break">
            {entry.name}：{[audiences[access], ...permissions].join("、")}
          </div>;
        })}
          {m.requires.includes("models") && <Alert type="warning" showIcon title="请求模型调用能力" description="需在模型网关单独授权并设置扩展预算。卸载会撤销授权并清零预算。"/>}
        <div>
          配置字段　
          {Object.entries(m.config)
            .map(([k, v]) => k + " (" + v + ")")
            .join("、") || "无"}
        </div>
        <div>
          贡献　
          {[
            m.directory && "企业目录",
            m.knowledgePolicy && "组策略",
            m.appearance && "实例品牌",
            ...(m.schedules ?? []).map(v => v.title),
            ...m.resources.map((v) => v.title),
            ...m.pages.map((v) => v.title),
            ...m.slots.map((v) => v.title),
          ]
            .filter(Boolean)
            .join("、") || "API"}
        </div>
      </div>
    );
  }
  return (
    <Space orientation="vertical" className="ms-full-width">
      {current?.uninstalled && manifest && (
        <Alert type="warning" showIcon title="重新安装将继承原有业务文件和配置"
          description="扩展标识相同不代表作者相同。请核实安装包来源和摘要，确认可以信任新版本访问原有数据。" />
      )}
      {previous && (
        <Card size="small" title="当前生效">
          {details(previous)}
        </Card>
      )}
      {manifest && (
        <Card size="small" title={restart ? "重启后生效" : "应用后生效"}>
          {details(manifest)}
          <Typography.Paragraph copyable>SHA-256 {candidate!.digest}</Typography.Paragraph>
        </Card>
      )}
      <Alert type={restart ? "info" : "success"} showIcon title={restart ? "应用后需要重启控制台" : "应用后立即生效，无需重启"}
        description={reason ?? "仅切换这个扩展，其他扩展和已打开的工作台保持运行。"}/>
      {!!changes.length && (
        <Card size="small" title="导航变更">
          {changes.map((v, i) => (
            <div key={i}>{v}</div>
          ))}
        </Card>
      )}
      {current && <Impact item={current} />}
      {previous && manifest && previous.author !== manifest.author && (
        <Alert type="warning" title="作者信息发生变化，请重新核实来源。" />
      )}
      <Alert
        type="warning"
        showIcon
        title={manifest ? "仅安装已独立核实来源和摘要的包" : restart ? "立即停止操作和调度，重启后完成停用" : "立即停止提供此扩展的所有能力"}
        description={
          manifest
            ? "服务端代码拥有控制层进程权限。同源页面可访问当前登录账号的数据。摘要无法证明作者身份。"
            : restart ? "保留配置和历史版本，可重新选择。" : "在途操作和定时任务会收到取消信号；保留配置和历史版本，可重新选择。"
        }
      />
    </Space>
  );
}
