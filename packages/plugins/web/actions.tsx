import { DependencyWarnings, useGrantCheck } from "@mothership/publications/web";
import { pluginComponentCount } from "../components";
import { Alert, Descriptions, Modal, Space, Typography } from "antd";
import { useMutation } from "@tanstack/react-query";
import { useRef } from "react";
import { usePageLeaveRegistration, type BrowserApi } from "@mothership/ui";
import { currentPluginVersion, pluginAdminApi, type PluginAvailabilityAction, type PluginEntry } from "./resource";

const messages = {
  enable: { title: "上架插件", confirm: "确认上架", impact: "保持当前使用授权。先前被平台停用的安装不会自动开启。" },
  disable: { title: "停用插件", confirm: "确认停用", impact: "停止分发；工作台成功同步后停用受管安装，保留数据。" },
  withdraw: { title: "下架版本", confirm: "确认下架", impact: "对应安装在成功同步后停用。下架当前版本不自动回退到旧版。" },
  restore: { title: "恢复版本", confirm: "恢复版本", impact: "恢复版本不会自动切换当前发布，也不会自动启用工作台安装。" },
} as const;

/** Confirms and applies an availability change with the snapshot shown when the action was opened. */
export function PluginAvailabilityDialog({ api, entry, action, refresh, onClose }: {
  api: BrowserApi; entry: PluginEntry; action: PluginAvailabilityAction; refresh: () => Promise<void>; onClose: () => void;
}) {
  const submitting = useRef(false);
  const recheck = action.type === "enable" || action.type === "restore";
  const grants = useGrantCheck(api, "/api/plugins/" + entry.id, entry.revision, recheck, action.type === "restore" ? action.version.id : undefined);
  const blocked = recheck && (!grants.isSuccess || grants.isFetching);
  const message = messages[action.type];
  const version = "version" in action ? ` v${action.version.definition.packageVersion}` : "";
  const mutation = useMutation({
    mutationFn: async () => { await pluginAdminApi(api).changeAvailability(entry, action); },
    onSuccess: async () => { await refresh(); onClose(); },
    onError: async error => { if ("status" in error && error.status === 409) await refresh(); },
  });
  const pending = mutation.isPending;
  const error = mutation.error;
  const conflict = error && "status" in error && error.status === 409;
  usePageLeaveRegistration(true, { pending, dirty: false });

  function confirm() {
    if (submitting.current || conflict || blocked) return;
    submitting.current = true;
    void mutation.mutateAsync().catch(() => undefined).finally(() => { submitting.current = false; });
  }

  return <Modal open width={560} title={`${message.title} · ${entry.name}${version}`}
    closable={!pending} keyboard={!pending} mask={{ closable: !pending }} onCancel={() => { if (!submitting.current) onClose(); }}
    okText={error && !conflict ? "重试" : message.confirm} cancelText="取消" confirmLoading={pending}
    cancelButtonProps={{ disabled: pending }} okButtonProps={{ danger: action.type === "disable" || action.type === "withdraw", disabled: !!conflict || blocked }}
    onOk={confirm}>
    <Space orientation="vertical" size={12} className="ms-full-width plugin-break">
      <Descriptions size="small" column={1} items={[
        { key: "target", label: "作用对象", children: "整个 Bundle 及其包含组件" },
        { key: "components", label: "组件数量", children: pluginComponentCount(("version" in action ? action.version : currentPluginVersion(entry))?.definition.components) },
      ]}/>
      {recheck && <DependencyWarnings check={grants}/>}
      <Typography.Text type="secondary">{message.impact}</Typography.Text>
      {error && <Alert type={conflict ? "warning" : "error"} showIcon title={conflict ? "插件状态已变化" : "操作未完成"}
        description={conflict ? "请关闭后重新打开，核对最新状态再提交。" : error.message}/>}
    </Space>
  </Modal>;
}
