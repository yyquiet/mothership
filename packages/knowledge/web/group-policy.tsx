import { Alert, Button, Modal, Select, Space, Tag, Typography } from "antd";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { referenceLabel } from "@mothership/publications/contracts";
import type { BrowserApi } from "@mothership/ui";
import type { KnowledgeEntry, KnowledgeGroupChoice, KnowledgeGroupState, KnowledgePolicyMember, KnowledgePolicyPreview } from "../contracts";
import { knowledgePath } from "./view";

function condition(choice: KnowledgeGroupChoice) {
  const { sourceId, kind, externalId } = choice;
  return { sourceId, kind, externalId };
}
function label(choice: KnowledgeGroupChoice) {
  return [choice.sourceName, choice.kind === "group" ? "用户组" : "部门", choice.name, choice.externalId].join(" · ");
}
function changes(title: string, members: KnowledgePolicyMember[]) {
  return <details open={members.length > 0}>
    <summary>{title}（{members.length}）</summary>
    {members.map(member => <div key={member.memberId} className="knowledge-break">{member.organization} · {member.name}（{member.userId}）</div>)}
  </details>;
}

/** Uses the server preview as the sole confirmation target, even when removing a frozen condition. */
export function GroupPolicy({ api, entry }: { api: BrowserApi; entry: KnowledgeEntry }) {
  const client = useQueryClient();
  const path = `${knowledgePath}/${entry.id}/group-policy`;
  const state = useQuery({ queryKey: [knowledgePath, entry.id, "group-policy"], queryFn: () => api<KnowledgeGroupState>(path),
    staleTime: 0, refetchInterval: 30000 });
  const [selected, setSelected] = useState<string>();
  const preview = useMutation({
    mutationFn: async (choice: KnowledgeGroupChoice | null) => {
      const proposal = { revision: entry.revision, policy: choice && condition(choice) };
      const result = await api<KnowledgePolicyPreview>(path + "/preview", "POST", proposal);
      return { proposal, result, choice: result.choice };
    },
  });
  const review = preview.data;
  const apply = useMutation({
    mutationFn: () => api(path, "PUT", { ...review!.proposal, previewId: review!.result.previewId }),
    onSuccess: async () => {
      preview.reset();
      setSelected(undefined);
      await Promise.all([client.invalidateQueries({ queryKey: [knowledgePath] }),
        client.invalidateQueries({ queryKey: ["enterprise-directories"] })]);
    },
  });
  if (state.error) return <Alert showIcon type="error" title="无法读取企业目录限制" description={state.error.message}
    action={<Button onClick={() => void state.refetch()}>重试</Button>}/>;
  if (!state.data || !state.data.policy && !state.data.options.length) return null;
  const { policy, options, available } = state.data;
  const choices: { label: string; value: string; choice: KnowledgeGroupChoice | null }[] = options.map(choice => ({ label: label(choice), value: JSON.stringify(condition(choice)), choice }));
  if (policy) choices.push({ label: "解除目录限制，仅保留现有授权", value: "none", choice: null });
  const target = choices.find(option => option.value === selected);
  return <Space orientation="vertical" size={12} className="ms-full-width">
    <Typography.Title level={5}>企业目录限制</Typography.Title>
    <div className="knowledge-break">{policy ? <><Tag color={available ? "success" : "error"}>{available ? "已生效" : "已冻结"}</Tag>{label(policy)}</> : "尚未绑定"}</div>
    {!available && <Alert showIcon type="warning" title="当前条件不可用，成员访问已冻结。解除限制可能恢复原授权范围内的访问。"/>}
    <Typography.Text type="secondary">已有组织或个人授权的成员，还须在当前组织满足所选条件。</Typography.Text>
    <Select aria-label="选择目录条件" placeholder="选择用户组或部门" className="ms-full-width" value={target?.value}
      options={choices} onChange={setSelected} disabled={preview.isPending || apply.isPending} showSearch={{ optionFilterProp: "label" }}/>
    <Button disabled={!target} loading={preview.isPending} onClick={() => { if (target) { apply.reset(); preview.mutate(target.choice); } }}>预览授权变化</Button>
    {preview.error && <Alert type="error" showIcon title={preview.error.message}/>}
    {review && <Modal open title="确认修改企业目录限制" okText="确认修改" cancelText="取消" confirmLoading={apply.isPending}
      okButtonProps={{ danger: review.result.gained.length > 0, disabled: apply.isError }}
      cancelButtonProps={{ disabled: apply.isPending }} onCancel={() => { if (!apply.isPending) preview.reset(); }}
      onOk={() => { if (!apply.isPending) apply.mutate(); }}>
      <Space orientation="vertical" className="ms-full-width">
        <strong className="knowledge-break">{review.choice ? label(review.choice) : "解除目录限制"}</strong>
        {review.choice && <Typography.Text className="knowledge-break" type="secondary">制品 {review.choice.digest} · 配置修订 {review.choice.configRevision}</Typography.Text>}
        <Typography.Text>以下仅列当前有效成员的授权变化，知识库启停和版本状态仍独立生效。</Typography.Text>
        {changes("失去访问", review.result.lost)}
        {changes("新增访问", review.result.gained)}
        <div>关联 Agent 与插件（{review.result.references.length}）</div>
        {review.result.references.map(referenceLabel).map(row => <div key={row.key}>{row.label}</div>)}
        {apply.error && <Alert showIcon type="error" title={apply.error.message} description="请取消本次确认，刷新后重新预览。"/>}
      </Space>
    </Modal>}
  </Space>;
}
