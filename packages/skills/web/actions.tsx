import { Alert, Form, Input, Modal, Space, Spin, Typography } from "antd";
import { useMutation, useQuery } from "@tanstack/react-query";
import { DependencyImpactList, PublicationSummary } from "@mothership/publications/web";
import type { ResourceReference } from "@mothership/publications/contracts";
import { readSkillImpact, skillPath, type SkillAction, type SkillApi, type SkillEntry, type SkillVersion } from "./resource";

const titles = {
  publish: "检查并发布", enable: "启用 Skill", disable: "停用 Skill", delete: "删除 Skill", discard: "丢弃草稿",
  copy: "复制为草稿", withdraw: "撤回版本", restore: "恢复版本",
} as const;

const descriptions = {
  enable: "启用后，具有授权的组织可使用尚未撤回的发布版本。",
  disable: "停用后组织不能使用此 Skill。保留草稿、历史版本和授权。",
  delete: "删除后全部版本和草稿将不可使用，并清理无引用文件。依赖此 Skill 的 Agent 将不可用；此操作无法恢复。",
  discard: "移除待发布草稿。当前发布、历史版本和授权保持原状。",
  withdraw: "固定此版本的 Agent 将失去对该版本的访问。撤回当前发布时不会自动切换到旧版本。",
  restore: "恢复该版本的可用性。当前发布指针和组织授权不变。",
} as const;

/** Confirms draft and availability changes with live checks tied to the observed resource revision. */
export function SkillActionDialog({ api, entry, action, notes, onNotes, onClose, onSuccess }: {
  api: SkillApi; entry: SkillEntry; action: SkillAction; notes: string; onNotes: (notes: string) => void;
  onClose: () => void; onSuccess: (versionId?: string) => void | Promise<void>;
}) {
  const proposed = action.type === "disable" ? { enabled: false } : action.type === "withdraw" ? { withdrawnVersionId: action.version.id } : null;
  const impacts = useQuery({
    queryKey: ["skill-impact", entry.id, entry.revision, proposed], enabled: proposed !== null, retry: false,
    queryFn: () => readSkillImpact(api, entry, proposed!),
  });
  const references = useQuery({ queryKey: ["skill-delete-references", entry.id, entry.revision], enabled: action.type === "delete", retry: false,
    queryFn: () => api<ResourceReference[]>(`${skillPath}/${entry.id}/references`) });
  const base = `${skillPath}/${entry.id}`;
  const revision = { revision: entry.revision };
  const check = useQuery({
    queryKey: ["skill-draft-check", entry.id, entry.revision], enabled: action.type === "publish", retry: false, gcTime: 0,
    queryFn: () => api<{ fileCount: number }>(`${base}/draft/check`, "POST", revision),
  });
  const update = useMutation({
    mutationFn: async () => {
      switch (action.type) {
        case "publish": return (await api<SkillVersion>(base + "/publish", "POST", { ...revision, notes })).id;
        case "enable":
        case "disable": await api(base + "/enabled", "PATCH", { ...revision, enabled: action.type === "enable" }); break;
        case "delete": await api(base, "DELETE", revision); break;
        case "discard": await api(base + "/draft", "DELETE", revision); break;
        case "copy": await api(`${base}/versions/${action.version.id}/copy-draft`, "POST", revision); break;
        case "withdraw": await api(`${base}/versions/${action.version.id}`, "DELETE", revision); break;
        case "restore": await api(`${base}/versions/${action.version.id}/restore`, "POST", revision); break;
      }
      return undefined;
    },
    onSuccess: async (versionId) => { await onSuccess(versionId); onClose(); },
  });
  const isPublish = action.type === "publish";
  const error = update.error ?? impacts.error ?? references.error;
  const danger = ["disable", "withdraw", "delete", "discard"].includes(action.type);
  const blocked = action.type === "delete" ? !references.isSuccess || references.isFetching
    : isPublish ? !check.isSuccess || check.isFetching : !!proposed && !impacts.isSuccess;
  return <Modal open title={`${titles[action.type]} · ${entry.name}${"version" in action ? ` v${action.version.number}` : ""}`}
    width={isPublish ? 680 : 560} okText={isPublish ? "确认发布" : titles[action.type]} cancelText={isPublish ? "返回配置" : "取消"}
    confirmLoading={update.isPending} okButtonProps={{ danger, disabled: blocked }}
    onOk={() => update.mutate()} onCancel={() => { if (!update.isPending) onClose(); }}>
    <Space orientation="vertical" className="ms-full-width" size={12}>
      {action.type === "publish" ? <>
        <PublicationSummary api={api} organizationIds={entry.organizationIds} enabled={entry.enabled}
          checks={check.error ? <Typography.Text type="danger">{check.error.message}</Typography.Text> : check.isFetching || !check.data
            ? <Space size={8}><Spin size="small"/>正在校验完整包…</Space>
            : <Typography.Text type="success">SKILL.md、路径和文件校验通过 · {check.data.fileCount} 个文件</Typography.Text>}
          impact="新版本将成为当前发布。已固定旧版本的 Agent 和已有会话保留其原版本。"/>
        <Form layout="vertical"><Form.Item label="更新说明（可选）" htmlFor="skill-release-notes" className="skill-notes-field">
          <Input.TextArea id="skill-release-notes" value={notes} onChange={(event) => onNotes(event.target.value)} disabled={update.isPending}
            maxLength={2000} showCount rows={3} placeholder="记录本次调整，随新版本保存。"/>
        </Form.Item></Form>
      </> : action.type === "copy" ? <>
        <Typography.Text>从 v{action.version.number} 创建待发布草稿，当前发布和授权保持原状。</Typography.Text>
        {entry.draft && <Alert type="warning" showIcon title="将替换现有待发布草稿"/>}
      </> : <Typography.Text>{descriptions[action.type]}</Typography.Text>}
      {proposed && (impacts.isPending ? <Spin size="small"/> : impacts.data?.length
        ? <DependencyImpactList api={api} impacts={impacts.data}/>
        : impacts.isSuccess && <Typography.Text type="secondary">没有受此操作影响的 Agent。</Typography.Text>)}
      {action.type === "delete" && (references.isPending ? <Spin size="small"/> : references.data?.length
        ? <div><Typography.Text strong>相关 Agent 版本 / 草稿</Typography.Text><ul>{references.data.map(ref =>
          <li key={`${ref.agentId}:${ref.agentVersionId ?? "draft"}`}>{ref.agentName} · {ref.agentVersionNumber === null ? "草稿" : `v${ref.agentVersionNumber}`}</li>)}</ul></div>
        : references.isSuccess && <Typography.Text type="secondary">暂无 Agent 引用。</Typography.Text>)}
      {error && <Alert type="error" showIcon title={error.message}/>}
    </Space>
  </Modal>;
}
