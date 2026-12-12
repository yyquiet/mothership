import { WorkDrawer, usePermissions } from "@mothership/ui";
import { useState } from "react";
import { Alert, Button, Checkbox, Form, Input, InputNumber, Select, Space, Typography } from "antd";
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
  const required = [{ required: true, message: "请填写此项" }];
  return <WorkDrawer title={w ? "修改工作台" : "分配工作台"} open size={560} submitting={save.isPending} onClose={onClose}
    footer={(close) => <Space wrap><Button onClick={close} disabled={save.isPending}>取消</Button><Button type="primary" onClick={() => form.submit()} loading={save.isPending} disabled={!w && (!members.length || !defaultPool)}>{w ? running ? "保存并重启" : "保存配置" : "确认分配"}</Button></Space>}>
    <Form layout="vertical" form={form} disabled={save.isPending} onValuesChange={() => { if (save.error) save.reset(); }} onFinish={values => save.mutate(values)}
      initialValues={{ ...options.defaults, image: options.defaultImage, ...initial, memberId: w?.memberId, poolId, preset: w ? "custom" : "default",
        expiresAt: initial?.expiresAt ? localTime(Date.parse(initial.expiresAt)) : pool ? localTime(Date.now() + 1000 * pool.defaultLeaseSeconds) : undefined, startNow: mayStart }}>
      {!w && !members.length && <Alert type="info" title="没有待分配工作台的启用成员"/>}
      {!w && !defaultPool && <Alert type="warning" title="没有可分配节点，请检查资源池容量与节点连接"/>}
      {w?.pendingConfig && <Alert type="info" title="修改上次未能应用的候选配置，当前工作台仍保留已生效配置。"/>}
      {running && <Alert type="warning" title="保存将重启工作台并中断当前任务，工作台文件会保留。"/>}
      <Form.Item><Alert type="info" showIcon title="/data 为持久化目录"
        description="请将需要保留的数据放在 /data 目录下，建议使用 /data/workspace。停止、重启和到期后会保留；移除工作台会删除这些数据。"/></Form.Item>
      <Form.Item name="memberId" label="成员" rules={required}><Select disabled={!!w} placeholder="选择成员" options={(w ? [w.member] : members).map(m => ({ value: m.id, label: m.name + " · " + m.email }))}/></Form.Item>
      <Form.Item name="poolId" label="资源池" rules={required} extra={w ? "工作台始终使用原资源池与数据节点。" : undefined}><Select disabled={!!w} placeholder="选择资源池"
        options={[...options.pools.map(p => ({ value: p.id, label: p.name, disabled: !p.availableNodeCount })), ...(w?.poolId && !pool ? [{ value: w.poolId, label: w.poolId }] : [])]}
        onChange={id => { setPool(id); form.setFieldValue("preset", "default"); preset("default", options.pools.find(p => p.id === id)); }}/></Form.Item>
      {pool && <Alert type="info" title={modeText[pool.mode]} description={pool.mode === "count" ? "按运行实例数分配名额，资源配置用于单个工作台。" : "启动前检查节点 CPU、内存与存储预留，停止和保留的工作台仍占存储。"}/>}
      <Form.Item name="image" label="兼容镜像" rules={required}><Select options={options.images.map(value => ({ value }))}/></Form.Item>
      <div className="ms-form-grid">{(["cpu","memoryMb","diskGb"] as const).map((name, i) =>
        <Form.Item key={name} name={name} label={["CPU（核）", "内存（MiB）", "存储预留（GiB）"][i]} rules={[...required, { type: "number", min: name === "diskGb" ? w?.diskGb ?? 1 : name === "cpu" ? 0.01 : 1, message: name === "diskGb" ? "存储预留仅可扩容" : "请输入有效的资源配置" }]}>
          <InputNumber changeOnBlur={false} precision={name === "cpu" ? undefined : 0} step={name === "cpu" ? 0.25 : 1}/>
        </Form.Item>)}</div>
      <Typography.Paragraph type="secondary">存储只支持扩容。Docker 节点按此值预留容量，实际写入量由底层文件系统管理。</Typography.Paragraph>
      <Form.Item name="preset" label="期限选择"><Select onChange={value => preset(value)} options={[
        ...(pool ? [{ value: "default", label: "默认 " + leaseText(pool.defaultLeaseSeconds) }, { value: "max", label: "最长 " + leaseText(pool.maxLeaseSeconds) }] : []),
        { value: "custom", label: "自定义到期时间" }]}/></Form.Item>
      <Form.Item name="expiresAt" label="到期时间" extra="到期后停止运行，工作台文件保留。" rules={[...required, { validator: async (_, value) => {
        if (pool && form.getFieldValue("preset") !== "custom") return;
        const ms = Date.parse(value);
        if (w && expired(w) && w.expiresAt && value === localTime(Date.parse(w.expiresAt))) throw new Error("请显式延长已到期工作台的期限");
        if (!Number.isFinite(ms) || ms < Date.now() + 59000) throw new Error("到期时间至少须保留 60 秒");
        if (pool && ms > Date.now() + pool.maxLeaseSeconds * 1000) throw new Error("到期时间超出资源池最长期限");
      } }]}><Input type="datetime-local" step={1} onChange={() => form.setFieldValue("preset", "custom")}/></Form.Item>
      {!w && mayStart && <Form.Item name="startNow" valuePropName="checked"><Checkbox>分配后立即启动</Checkbox></Form.Item>}
      {save.error && <Alert type="error" title={save.error.message} description={admissionHelp(save.error, pool, !!w)}/>}
    </Form>
  </WorkDrawer>;
}
