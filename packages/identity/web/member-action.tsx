import { useState } from "react";
import { Alert, Modal, Radio, Space } from "antd";
import { useMutation } from "@tanstack/react-query";

export type MemberAction = "remove" | "disable" | "restore";
/** Confirms the membership change and, for removal, its workspace disposition. */
export function MemberActionModal({ action, member, workspace, canDeleteWorkspace, api, base, onClose, onSaved }: {
  canDeleteWorkspace: boolean; action: MemberAction; member: { id: string; generation: string; name: string }; workspace?: { persistent: boolean } | null; base: string;
  api: <T>(path: string, method?: string, data?: unknown) => Promise<T>; onClose: () => void; onSaved: () => void;
}) {
  const [choice, setChoice] = useState("retain");
  const remove = action === "remove", disable = action === "disable";
  const title = remove ? "移出组织" : disable ? "停用成员" : "恢复成员";
  const mutation = useMutation({ mutationFn: () => api(base + "/members/" + member.id, remove ? "DELETE" : "PATCH",
    remove ? { generation: member.generation, workspace: !canDeleteWorkspace || workspace === null ? "retain" : choice } : { active: !disable }), onSuccess: onSaved });
  return <Modal open title={title} okText={remove ? "确认移出" : disable ? "确认停用" : "确认恢复"} okButtonProps={{ danger: remove || disable }}
    onOk={() => mutation.mutate()} confirmLoading={mutation.isPending} onCancel={() => { if (!mutation.isPending) onClose(); }}>
    <p><strong>{member.name}</strong> · {remove ? "该账号在本组织的访问权限将立即收回，其他组织不受影响。" :
      disable ? "暂停本组织访问并请求停止工作台。恢复成员后可手动启动。" : "恢复本组织访问；成员可手动启动工作台。"}</p>
    {remove && workspace === undefined && <Alert type="info" title="尚未确认工作台状态。如果该成员有工作台，将按你的选择处理。"/>}
    {remove && workspace !== null && <Radio.Group value={canDeleteWorkspace ? choice : "retain"} onChange={e => setChoice(e.target.value)}><Space orientation="vertical">
      <Radio value="retain">停止并保留工作台<small className="ms-cell-note">重新邀请同一账号加入本组织后，可恢复原工作台。</small></Radio>
      {canDeleteWorkspace && <Radio value="delete">一并移除工作台<small className="ms-cell-note">删除工作台及全部数据，此操作无法恢复。</small></Radio>}
    </Space></Radio.Group>}
    {workspace && !workspace.persistent && (disable || (remove && choice === "retain")) && <Alert type="warning" title="历史工作台尚未验证持久化，需迁移工作台数据。"/>}
    {mutation.error && <Alert type="error" title={mutation.error.message}/>}
  </Modal>;
}
