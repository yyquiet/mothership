import { requiredTextRules, translatedText, useT } from "@mothership/ui/i18n";
import { FailureText, WorkDrawer } from "@mothership/ui";
import { Alert, Form, Input, InputNumber, Select, Tag } from "antd";
import { useMutation } from "@tanstack/react-query";
import { modeText, type Api, type Pool, type RuntimeNode } from "./types";
import { runtimePages, type RuntimePageKind } from "./runtime-config";

const required = [{ required: true, message: translatedText("common.required") }];
type FormProps = { api: Api; kind: RuntimePageKind; onClose: () => void; onSaved: () => void };

/** Edits a pool's mutable labels and lease policy; purpose and scheduling mode stay fixed. */
export function PoolForm({ api, kind, pool, onClose, onSaved }: Omit<FormProps, "onSaved"> & { pool?: Pool; onSaved: (pool: Pool) => void }) {
  const t = useT();
  const view = runtimePages[kind];
  const [form] = Form.useForm();
  const initialLease = pool?.defaultLeaseSeconds ?? view.lease, initialMax = pool?.maxLeaseSeconds ?? view.maxLease;
  const initialUnit = initialLease % 86400 === 0 && initialMax % 86400 === 0 ? 86400 : initialLease % 3600 === 0 && initialMax % 3600 === 0 ? 3600 : 60;
  const unit = Form.useWatch("unit", form) ?? initialUnit;
  const unitName = unit === 86400 ? t("sandboxes.days") : unit === 3600 ? t("sandboxes.hours") : t("sandboxes.minutes");
  const save = useMutation({ mutationFn: (v: { name: string; mode: string; tags: string[]; lease: number; maxLease: number; unit: number }) =>
    api<Pool>(view.base + "/pools" + (pool ? "/" + encodeURIComponent(pool.id) : ""), pool ? "PATCH" : "POST", {
      name: v.name.trim(), ...(pool ? {} : { mode: v.mode }),
      tags: v.tags.map(tag => tag.normalize("NFKC").trim()),
      defaultLeaseSeconds: Math.round(v.lease * v.unit), maxLeaseSeconds: Math.round(v.maxLease * v.unit),
    }), onSuccess: onSaved });
  return <WorkDrawer title={pool ? t("sandboxes.editPool") : t("sandboxes.newPool")} open size={560} onClose={onClose}
    submitText={pool ? t("common.save") : t("sandboxes.createPool")} onSubmit={() => form.submit()} submitting={save.isPending}
    cancelButtonProps={{ disabled: save.isPending }}>
    <Form form={form} layout="vertical" disabled={save.isPending} onFinish={v => save.mutate(v)}
      initialValues={{ name: pool?.name, mode: pool?.mode ?? "resources", tags: pool?.tags.filter(t => t !== view.tag) ?? [], unit: initialUnit, lease: initialLease / initialUnit, maxLease: initialMax / initialUnit }}>
      <Form.Item name="name" label={t("sandboxes.poolName")} rules={requiredTextRules()}><Input maxLength={120}/></Form.Item>
      <Form.Item label={t("common.purpose")}><Tag>{view.purpose}</Tag><small className="ms-cell-note">{t("sandboxes.thisPageDeterminesThePoolsFixed")}</small></Form.Item>
      <Form.Item name="mode" label={t("sandboxes.schedulingMode")} rules={required} extra={pool ? t("sandboxes.permanentAfterCreation") : undefined}>
        <Select disabled={!!pool} options={Object.entries(modeText).map(([value,label]) => ({ value,label }))}/>
      </Form.Item>
      <Form.Item name="tags" label={t("sandboxes.customTags")} extra={t("sandboxes.pressEnterToAddTagsSuch")}
        rules={[{ validator: async (_, tags: string[] = []) => {
          if (tags.length > 31) return Promise.reject(translatedText("sandboxes.upTo31CustomTags"));
          for (const tag of tags) {
            const value = tag.normalize("NFKC").trim();
            if (!value || value.length > 64) return Promise.reject(translatedText("sandboxes.tagsMustContain164Characters"));
            if (value.toLowerCase() === "usage" || value.toLowerCase().startsWith("usage:")) return Promise.reject(translatedText("sandboxes.theUsagePrefixIsReserved"));
          }
        } }]}>
        <Select mode="tags" open={false} tokenSeparators={[",", "，"]} placeholder={t("sandboxes.eGEnvProd")} aria-label={t("sandboxes.customTags")}/>
      </Form.Item>
      <Form.Item name="unit" label={t("sandboxes.timeUnit")} rules={required}><Select options={[{ value:60,label:t("sandboxes.minutes") },{ value:3600,label:t("sandboxes.hours") },{ value:86400,label:t("sandboxes.days") }]}
        onChange={(next: number) => form.setFieldsValue({ lease: form.getFieldValue("lease") * unit / next, maxLease: form.getFieldValue("maxLease") * unit / next })}/></Form.Item>
      <div className="ms-form-grid">
        <Form.Item name="lease" label={t("sandboxes.defaultLeaseLabel", { unit: unitName })} rules={required}><InputNumber min={60/unit} max={94608000/unit}/></Form.Item>
        <Form.Item name="maxLease" label={t("sandboxes.maximumLeaseLabel", { unit: unitName })} dependencies={["lease"]} rules={[...required,{ validator: async (_,v) => {
          if (v < form.getFieldValue("lease")) return Promise.reject(translatedText("sandboxes.maximumLeaseMustCoverTheDefault"));
        } }]}><InputNumber min={60/unit} max={94608000/unit}/></Form.Item>
      </div>
      {save.error && <Alert type="error" title={<FailureText failure={save.error}/>}/>}
    </Form>
  </WorkDrawer>;
}

/** Edits node configuration while retaining ordinary data-location and capacity safety constraints. */
export function NodeForm({ api, kind, pools, initialPool, node, onClose, onSaved }: FormProps & { pools: Pool[]; initialPool: Pool; node?: RuntimeNode }) {
  const t = useT();
  const view = runtimePages[kind];
  const [form] = Form.useForm();
  const poolId = Form.useWatch("poolId", form) ?? initialPool.id;
  const pool = pools.find(p => p.id === poolId) ?? initialPool;
  const locked = node?.configurationLocked;
  const save = useMutation({ mutationFn: (v: Record<string, string | number>) => {
    const { name, poolId, baseUrl, apiKey, workspaceRoot, maxSandboxes, cpuCapacity, memoryCapacityMb, diskCapacityGb } = v;
    const fields = {
      name, poolId, baseUrl, workspaceRoot,
      ...(pool.mode === "count" ? { maxSandboxes } : { cpuCapacity, memoryCapacityMb, diskCapacityGb }),
    };
    const previous: Record<string, string | number | undefined> = node ? { name: node.name, poolId: node.poolId, baseUrl: node.baseUrl,
      workspaceRoot: node.workspaceRoot, maxSandboxes: node.maxSandboxes, cpuCapacity: node.capacity?.cpu,
      memoryCapacityMb: node.capacity?.memoryMb, diskCapacityGb: node.capacity?.diskGb } : {};
    const changes = Object.fromEntries(Object.entries(fields).filter(([key, value]) => value !== undefined && (!node || value !== previous[key])));
    return api(view.base + "/nodes" + (node ? "/" + encodeURIComponent(node.id) : ""), node ? "PATCH" : "POST", {
      ...changes, ...(apiKey ? { apiKey } : {}),
    });
  }, onSuccess: onSaved });
  return <WorkDrawer title={node ? t("sandboxes.editNode") : t("sandboxes.connectNode")} open size={560} onClose={onClose}
    submitText={node ? t("sandboxes.saveNode") : t("sandboxes.connectNode")} onSubmit={() => form.submit()} submitting={save.isPending}
    cancelButtonProps={{ disabled: save.isPending }} styles={{ body: { maxHeight: "calc(100dvh - 210px)", overflowY: "auto" } }}>
    <Form form={form} layout="vertical" disabled={save.isPending} onFinish={v => save.mutate(v)}
      initialValues={{ poolId: initialPool.id, name: node?.name, baseUrl: node?.baseUrl, workspaceRoot: node?.workspaceRoot ?? "/workspace", maxSandboxes: node?.maxSandboxes ?? 10,
        cpuCapacity: node?.capacity?.cpu ?? 16, memoryCapacityMb: node?.capacity?.memoryMb ?? 32768, diskCapacityGb: node?.capacity?.diskGb ?? 500 }}>
      <Form.Item name="poolId" label={t("sandboxes.parentPool")} rules={required}><Select disabled={!!node}
        options={pools.filter(p => p.active || p.id === node?.poolId).map(p => ({ value:p.id,label:p.name + " · " + modeText[p.mode] }))}/></Form.Item>
      <Form.Item name="name" label={t("sandboxes.nodeName")} rules={requiredTextRules()}><Input maxLength={120}/></Form.Item>
      <Form.Item name="baseUrl" label={t("sandboxes.nodeEndpoint")} rules={required}><Input readOnly={locked} placeholder="http://node:8080"/></Form.Item>
      <Form.Item name="apiKey" label={t("sandboxes.nodeApiKey")} dependencies={["baseUrl"]} rules={[{ validator: async (_,v) => {
        if (!v && (!node || node.baseUrl !== form.getFieldValue("baseUrl"))) return Promise.reject(translatedText("sandboxes.aKeyIsRequiredForNew"));
      } }]}><Input.Password autoComplete="new-password" placeholder={node ? t("sandboxes.leaveBlankToKeepTheKey") : t("sandboxes.enterNodeKey")}/></Form.Item>
      <Form.Item name="workspaceRoot" label={kind === "workspace" ? t("sandboxes.workspaceDataDirectory") : t("sandboxes.nodeDataRoot")} rules={required}
        extra={locked ? t("sandboxes.existingDataInstancesOrAnUnverified") : undefined}><Input readOnly={locked}/></Form.Item>
      {pool.mode === "count" ? <Form.Item name="maxSandboxes" label={t("sandboxes.instanceCapacity")} rules={required} extra={t("sandboxes.allocateByRunningInstanceCount")}>
        <InputNumber min={node ? node.allocatedCount : 1} precision={0}/>
      </Form.Item> : <><div className="ms-form-grid">{(["cpuCapacity","memoryCapacityMb","diskCapacityGb"] as const).map((name,i) =>
        <Form.Item name={name} key={name} label={[t("sandboxes.cpuCores"),t("sandboxes.memoryMib"),t("sandboxes.reservedStorageGib")][i]} rules={required}>
          <InputNumber min={i === 0 ? 0.01 : 1} precision={i === 0 ? undefined : 0}/>
        </Form.Item>)}</div><p>{t("sandboxes.capacityMustCoverAllocationsAndStorage")}</p></>}
      {save.error && <Alert type="error" title={<FailureText failure={save.error}/>}/>}
    </Form>
  </WorkDrawer>;
}
