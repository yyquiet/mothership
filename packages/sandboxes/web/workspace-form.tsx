import { translatedText, useT } from "@mothership/ui/i18n";
import { FailureText, CalendarInput, WorkDrawer, usePermissions } from "@mothership/ui";
import { useState } from "react";
import { Alert, Button, Checkbox, Form, InputNumber, Select, Space, Typography } from "antd";
import { useMutation } from "@tanstack/react-query";
import { admissionHelp, expired, leaseText, modeText, type Api, type Member, type Workspace, type WorkspaceOptions } from "./types";

function localTime(ms: number) {
  const d = new Date(ms);
  return new Date(ms - d.getTimezoneOffset() * 60000).toISOString().slice(0, 19);
}

/** Edits a logical workspace in place, preserving its original pool and data location. */
export function WorkspaceForm({ api, base, options, members, workspace: w, onClose, onSaved }: {
  api: Api; base: string; options: WorkspaceOptions; members: Member[]; workspace?: Workspace;
  onClose: () => void; onSaved: (result: Workspace) => void;
}) {
  const t = useT();
  const startScope = usePermissions()["workspace.start"];
  const mayStart = startScope === "all" || startScope === "organization";
  const [form] = Form.useForm();
  const defaultPool = options.pools.find(p => p.id === options.defaultPoolId && p.availableNodeCount) ?? options.pools.find(p => p.availableNodeCount);
  const [poolId, setPool] = useState(w ? w.poolId : defaultPool?.id);
  const pool = options.pools.find(p => p.id === poolId);
  const initial = w?.pendingConfig ?? w;
  const running = w?.state === "ready";
  const save = useMutation({ mutationFn: (values: Record<string, unknown>) => {
    const { image, cpu, memoryMb, diskGb, memberId, startNow } = values;
    const duration = pool && (values.preset === "default" ? pool.defaultLeaseSeconds : values.preset === "max" ? pool.maxLeaseSeconds : null);
    const expiresAt = duration ? new Date(Date.now() + duration * 1000).toISOString() :
      initial?.expiresAt && values.expiresAt === localTime(Date.parse(initial.expiresAt)) ? initial.expiresAt : new Date(String(values.expiresAt)).toISOString();
    // Omit an untouched deadline: the server treats expiresAt as an explicit lease renewal.
    const renew = !w || duration || expiresAt !== initial?.expiresAt;
    const config = { image, cpu, memoryMb, diskGb };
    // Only patch changed fields: the server retains the latest candidate during failure recovery.
    const patch = Object.fromEntries(Object.entries(config).filter(([key, value]) => initial?.[key as keyof typeof config] !== value));
    return w ? api<Workspace>(base + "/" + w.id, "PATCH", { ...patch, ...(renew ? { expiresAt } : {}) }) :
      api<Workspace>(base, "POST", { ...config, expiresAt, memberId, poolId, startNow: mayStart && startNow });
  }, onSuccess: onSaved });
  function preset(value: string, p = pool) {
    if (p && value !== "custom") form.setFieldValue("expiresAt", localTime(Date.now() + 1000 * (value === "max" ? p.maxLeaseSeconds : p.defaultLeaseSeconds)));
  }
  const required = [{ required: true, message: translatedText("common.required") }];
  return <WorkDrawer title={w ? t("sandboxes.editWorkspace") : t("sandboxes.assignWorkspace")} open size={560} submitting={save.isPending} onClose={onClose}
    footer={(close) => <Space wrap><Button onClick={close} disabled={save.isPending}>{t("common.cancel")}</Button><Button type="primary" onClick={() => form.submit()} loading={save.isPending} disabled={!w && (!members.length || !defaultPool)}>{w ? running ? t("sandboxes.saveAndRestart") : t("sandboxes.saveSettings") : t("sandboxes.confirmAssignment")}</Button></Space>}>
    <Form layout="vertical" form={form} disabled={save.isPending} onValuesChange={() => { if (save.error) save.reset(); }} onFinish={values => save.mutate(values)}
      initialValues={{ ...options.defaults, image: options.defaultImage, ...initial, memberId: w?.memberId, poolId, preset: w ? "custom" : "default",
        expiresAt: initial?.expiresAt ? localTime(Date.parse(initial.expiresAt)) : pool ? localTime(Date.now() + 1000 * pool.defaultLeaseSeconds) : undefined, startNow: mayStart }}>
      {!w && !members.length && <Alert type="info" title={t("sandboxes.allActiveMembersAlreadyHaveWorkspaces")}/>}
      {!w && !defaultPool && <Alert type="warning" title={t("sandboxes.noEligibleNodesCheckPoolCapacity")}/>}
      {w?.pendingConfig && <Alert type="info" title={t("sandboxes.editTheCandidateThatFailedTo")}/>}
      {running && <Alert type="warning" title={t("sandboxes.savingRestartsTheWorkspaceAndInterrupts")}/>}
      <Form.Item><Alert type="info" showIcon title={t("sandboxes.persistentDirectoryData")}
        description={t("sandboxes.keepDataInDataPreferablyData")}/></Form.Item>
      <Form.Item name="memberId" label={t("common.member")} rules={required}><Select disabled={!!w} placeholder={t("sandboxes.chooseMember")} options={(w ? [w.member] : members).map(m => ({ value: m.id, label: m.name + " · " + m.email }))}/></Form.Item>
      <Form.Item name="poolId" label={t("sandboxes.pool")} rules={required} extra={w ? t("sandboxes.theOriginalPoolAndDataNode") : undefined}><Select disabled={!!w} placeholder={t("sandboxes.selectPool")}
        options={[...options.pools.map(p => ({ value: p.id, label: p.name, disabled: !p.availableNodeCount })), ...(w?.poolId && !pool ? [{ value: w.poolId, label: w.poolId }] : [])]}
        onChange={id => { setPool(id); form.setFieldValue("preset", "default"); preset("default", options.pools.find(p => p.id === id)); }}/></Form.Item>
      {pool && <Alert type="info" title={modeText[pool.mode]} description={pool.mode === "count" ? t("sandboxes.slotsDependOnRunningInstancesResources") : t("sandboxes.startupChecksCpuMemoryAndReserved")}/>}
      <Form.Item name="image" label={t("sandboxes.compatibleImage")} rules={required}><Select options={options.images.map(value => ({ value }))}/></Form.Item>
      <div className="ms-form-grid">{(["cpu","memoryMb","diskGb"] as const).map((name, i) =>
        <Form.Item key={name} name={name} label={[t("sandboxes.cpuCores"), t("sandboxes.memoryMib"), t("sandboxes.reservedStorageGib")][i]} rules={[...required, { type: "number", min: name === "diskGb" ? w?.diskGb ?? 1 : name === "cpu" ? 0.01 : 1, message: translatedText(name === "diskGb" ? "sandboxes.reservedStorageCanOnlyIncrease" : "sandboxes.enterValidResourceSettings") }]}>
          <InputNumber changeOnBlur={false} precision={name === "cpu" ? undefined : 0} step={name === "cpu" ? 0.25 : 1}/>
        </Form.Item>)}</div>
      <Typography.Paragraph type="secondary">{t("sandboxes.storageCanOnlyIncreaseDockerNodes")}</Typography.Paragraph>
      <Form.Item name="preset" label={t("sandboxes.leaseDuration")}><Select onChange={value => preset(value)} options={[
        ...(pool ? [{ value: "default", label: t("sandboxes.default3") + leaseText(pool.defaultLeaseSeconds) }, { value: "max", label: t("sandboxes.maximum3") + leaseText(pool.maxLeaseSeconds) }] : []),
        { value: "custom", label: t("sandboxes.customExpiry") }]}/></Form.Item>
      <Form.Item name="expiresAt" label={t("sandboxes.expires")} extra={t("sandboxes.workspaceStopsAtExpiryFilesAre")} rules={[...required, { validator: async (_, value) => {
        if (pool && form.getFieldValue("preset") !== "custom") return;
        const ms = Date.parse(value);
        if (w && expired(w) && w.expiresAt && value === localTime(Date.parse(w.expiresAt))) return Promise.reject(translatedText("sandboxes.explicitlyExtendThisExpiredWorkspace"));
        if (!Number.isFinite(ms) || ms < Date.now() + 59000) return Promise.reject(translatedText("sandboxes.allowAtLeast60SecondsBefore"));
        if (pool && ms > Date.now() + pool.maxLeaseSeconds * 1000) return Promise.reject(translatedText("sandboxes.expiryExceedsTheMaximumLease"));
      } }]}><CalendarInput withTime onChange={() => form.setFieldValue("preset", "custom")}/></Form.Item>
      {!w && mayStart && <Form.Item name="startNow" valuePropName="checked"><Checkbox>{t("sandboxes.startImmediatelyAfterAssignment")}</Checkbox></Form.Item>}
      {save.error && <Alert type="error" title={<FailureText failure={save.error}/>} description={admissionHelp(save.error, pool, !!w)}/>}
    </Form>
  </WorkDrawer>;
}
