import { FailureText } from "@mothership/ui";
import { referenceLabel } from "@mothership/publications/web";
import { translate, useT } from "@mothership/ui/i18n";
import { Alert, Button, Modal, Select, Space, Tag, Typography } from "antd";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { BrowserApi } from "@mothership/ui";
import type { KnowledgeEntry, KnowledgeGroupChoice, KnowledgeGroupState, KnowledgePolicyMember, KnowledgePolicyPreview } from "../contracts";
import { knowledgePath } from "./view";

function condition(choice: KnowledgeGroupChoice) {
  const { sourceId, kind, externalId } = choice;
  return { sourceId, kind, externalId };
}
function label(choice: KnowledgeGroupChoice) {
  return [choice.sourceName, choice.kind === "group" ? translate("common.group") : translate("common.department"), choice.name, choice.externalId].join(" · ");
}
function changes(title: string, members: KnowledgePolicyMember[]) {
  return <details open={members.length > 0}>
    <summary>{translate("common.labeledValue", { label: title, value: members.length })}</summary>
    {members.map(member => <div key={member.memberId} className="knowledge-break">{member.organization} · {translate("common.labeledValue", { label: member.name, value: member.userId })}</div>)}
  </details>;
}

/** Uses the server preview as the sole confirmation target, even when removing a frozen condition. */
export function GroupPolicy({ api, entry }: { api: BrowserApi; entry: KnowledgeEntry }) {
  const t = useT();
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
  if (state.error) return <Alert showIcon type="error" title={t("knowledge.couldNotLoadDirectoryRestrictions")} description={<FailureText failure={state.error}/>}
    action={<Button onClick={() => void state.refetch()}>{t("common.retry")}</Button>}/>;
  if (!state.data || !state.data.policy && !state.data.options.length) return null;
  const { policy, options, available } = state.data;
  const choices: { label: string; value: string; choice: KnowledgeGroupChoice | null }[] = options.map(choice => ({ label: label(choice), value: JSON.stringify(condition(choice)), choice }));
  if (policy) choices.push({ label: t("knowledge.removeRestrictionsAndKeepCurrentGrants"), value: "none", choice: null });
  const target = choices.find(option => option.value === selected);
  return <Space orientation="vertical" size={12} className="ms-full-width">
    <Typography.Title level={5}>{t("knowledge.directoryRestrictions")}</Typography.Title>
    <div className="knowledge-break">{policy ? <><Tag color={available ? "success" : "error"}>{available ? t("knowledge.active") : t("common.frozen")}</Tag>{label(policy)}</> : t("knowledge.notLinked")}</div>
    {!available && <Alert showIcon type="warning" title={t("knowledge.conditionUnavailableMemberAccessIsFrozen")}/>}
    <Typography.Text type="secondary">{t("knowledge.membersWithPersonalOrOrganizationGrants")}</Typography.Text>
    <Select aria-label={t("knowledge.selectDirectoryCondition")} placeholder={t("knowledge.chooseGroupOrDepartment")} className="ms-full-width" value={target?.value}
      options={choices} onChange={setSelected} disabled={preview.isPending || apply.isPending} showSearch={{ optionFilterProp: "label" }}/>
    <Button disabled={!target} loading={preview.isPending} onClick={() => { if (target) { apply.reset(); preview.mutate(target.choice); } }}>{t("knowledge.previewAccessChanges")}</Button>
    {preview.error && <Alert type="error" showIcon title={<FailureText failure={preview.error}/>}/>}
    {review && <Modal open title={t("knowledge.confirmDirectoryRestrictions")} okText={t("common.confirmChanges")} cancelText={t("common.cancel")} confirmLoading={apply.isPending}
      okButtonProps={{ danger: review.result.gained.length > 0, disabled: apply.isError }}
      cancelButtonProps={{ disabled: apply.isPending }} onCancel={() => { if (!apply.isPending) preview.reset(); }}
      onOk={() => { if (!apply.isPending) apply.mutate(); }}>
      <Space orientation="vertical" className="ms-full-width">
        <strong className="knowledge-break">{review.choice ? label(review.choice) : t("knowledge.removeDirectoryRestrictions")}</strong>
        {review.choice && <Typography.Text className="knowledge-break" type="secondary">{t("knowledge.artifact")} {review.choice.digest} {t("knowledge.configRevision")} {review.choice.configRevision}</Typography.Text>}
        <Typography.Text>{t("knowledge.onlyChangesForActiveMembersAre")}</Typography.Text>
        {changes(t("knowledge.losingAccess"), review.result.lost)}
        {changes(t("knowledge.gainingAccess"), review.result.gained)}
        <div>{t("knowledge.linkedCount", { count: review.result.references.length })}</div>
        {review.result.references.map(referenceLabel).map(row => <div key={row.key}>{row.label}</div>)}
        {apply.error && <Alert showIcon type="error" title={<FailureText failure={apply.error}/>} description={t("knowledge.cancelThisConfirmationRefreshAndPreview")}/>}
      </Space>
    </Modal>}
  </Space>;
}
