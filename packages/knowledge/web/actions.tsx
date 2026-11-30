import { Alert, Button, Modal, Space, Spin, Typography } from "antd";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { usePageLeaveRegistration, type BrowserApi } from "@mothership/ui";
import type { ResourceReference } from "@mothership/publications/contracts";
import { ResourceReferenceList } from "@mothership/publications/web";
import type { KnowledgeEntry } from "../contracts";
import { knowledgeName, knowledgePath } from "./view";

export type KnowledgeAction = "enable" | "disable" | "unlink";

/** Confirms access changes against the reviewed revision and displays actual Agent references. */
export function KnowledgeActionDialog({ api, entry: openedEntry, action, onClose, onUnlinked }: {
  api: BrowserApi; entry: KnowledgeEntry; action: KnowledgeAction; onClose: () => void; onUnlinked: (id: string) => void;
}) {
  const client = useQueryClient();
  const [entry, setEntry] = useState(openedEntry);
  const [reloadError, setReloadError] = useState<string>();
  const [reloading, setReloading] = useState(false);
  const references = useQuery({ queryKey: [knowledgePath, entry.id, "references"], staleTime: 0,
    queryFn: () => api<ResourceReference[]>(`${knowledgePath}/${entry.id}/references`) });
  const save = useMutation({ mutationFn: () => {
    if (action === "unlink" && entry.maintenance) throw new Error("存在未完成资料操作，请先在操作记录核实恢复后再解除关联。");
    return action === "unlink" ? api(`${knowledgePath}/${entry.id}`, "DELETE", { revision: entry.revision })
      : api(`${knowledgePath}/${entry.id}/enabled`, "PUT", { enabled: action === "enable", revision: entry.revision });
  },
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: [knowledgePath] });
      if (action === "unlink") onUnlinked(entry.id);
      onClose();
    } });
  usePageLeaveRegistration(true, { dirty: false, pending: save.isPending });
  async function reload() {
    setReloading(true);
    setReloadError(undefined);
    try { setEntry(await api<KnowledgeEntry>(`${knowledgePath}/${entry.id}`)); save.reset(); await references.refetch(); }
    catch (error) { setReloadError(error instanceof Error ? error.message : "无法读取最新状态"); }
    finally { setReloading(false); }
  }
  const title = action === "unlink" ? "解除关联" : action === "enable" ? "启用平台访问" : "停用平台访问";
  return <Modal open title={`${title} · ${knowledgeName(entry)}？`} onCancel={onClose} closable={!save.isPending}
    mask={{ closable: !save.isPending }} keyboard={!save.isPending} confirmLoading={save.isPending}
    okText={title} cancelText="取消" okButtonProps={{ danger: action !== "enable", disabled: references.isPending || references.isError || reloading || action === "unlink" && entry.maintenance }}
    cancelButtonProps={{ disabled: save.isPending }} onOk={() => save.mutate()}>
    <Space orientation="vertical" size={16} className="ms-full-width">
      {save.error && <Alert showIcon type="error" title={save.error.message} description="没有覆盖新的修订。可重新读取当前状态，核对后再次确认。"
        action={<Button onClick={() => void reload()} loading={reloading}>读取最新状态</Button>}/>}
      {reloadError && <Alert type="error" title={reloadError}/>}
      <Typography.Paragraph>{action === "unlink"
        ? "撤销平台访问并清理本地关联。WeKnora 中的知识库、配置和资料全部保留，不删除上游库；重新关联后需要重新启用和授权。"
        : action === "disable" ? "获授权组织将无法继续检索或读取原文。资料、配置和组织授权保留；恢复后按当前授权重新可用。"
          : "只启用平台访问，不自动授权组织。实际检索仍须满足当前组织授权、上游可用和资料就绪条件。"}</Typography.Paragraph>
      {entry.maintenance && <Alert type="warning" showIcon title="知识库仍在维护中" description={action === "unlink" ? "请先在操作记录核实恢复，不能通过解除关联跳过维护屏障；仍可停用或收窄授权。" : "启用访问不会绕过维护期间的检索限制。"}/>}
      <div><Typography.Text strong>引用此知识库的 Agent</Typography.Text>
        {references.isPending ? <Spin/> : references.error ? <Alert type="error" title={references.error.message}
          action={<Button onClick={() => void references.refetch()}>重试</Button>}/> : <ResourceReferenceList api={api} references={references.data ?? []}/>}
      </div>
      {action !== "enable" && <Typography.Text type="secondary">相关 Agent 在访问此知识库时将失去可用依赖；已进入对话历史的片段无法远程撤回。</Typography.Text>}
    </Space>
  </Modal>;
}
