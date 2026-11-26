import { Alert, Button, Drawer, Form, Input, InputNumber, Select, Space } from "antd";
import { useMutation } from "@tanstack/react-query";
import { modeText, type Api, type Pool, type RuntimeNode } from "./types";

const required = [{ required: true, message: "请填写此项" }];
type FormProps = { api: Api; onClose: () => void; onSaved: () => void };

/** Edits a custom pool's lease policy without changing its scheduling mode. */
export function PoolForm({ api, pool, onClose, onSaved }: FormProps & { pool?: Pool }) {
  const [form] = Form.useForm();
  const save = useMutation({ mutationFn: (v: { name: string; mode: string; days: number; maxDays: number }) =>
    api("/api/runtime/pools" + (pool ? "/" + encodeURIComponent(pool.id) : ""), pool ? "PATCH" : "POST", {
      name: v.name.trim(), ...(pool ? {} : { mode: v.mode }), defaultLeaseSeconds: Math.round(v.days * 86400), maxLeaseSeconds: Math.round(v.maxDays * 86400),
    }), onSuccess: onSaved });
  return <Drawer title={pool ? "修改资源池" : "新建资源池"} open size="min(460px,100vw)" onClose={save.isPending ? undefined : onClose}
    footer={<Space wrap><Button disabled={save.isPending} onClick={onClose}>取消</Button><Button type="primary" loading={save.isPending} onClick={() => form.submit()}>{pool ? "保存" : "创建资源池"}</Button></Space>}>
    <Form form={form} layout="vertical" disabled={save.isPending} onFinish={v => save.mutate(v)}
      initialValues={{ name: pool?.name, mode: pool?.mode ?? "resources", days: (pool?.defaultLeaseSeconds ?? 2592000) / 86400, maxDays: (pool?.maxLeaseSeconds ?? 2592000) / 86400 }}>
      <Form.Item name="name" label="资源池名称" rules={[{ required: true, whitespace: true }]}><Input maxLength={120}/></Form.Item>
      <Form.Item name="mode" label="调度模式" rules={required}><Select disabled={!!pool} options={Object.entries(modeText).map(([value,label]) => ({ value,label }))}/></Form.Item>
      <div className="ms-form-grid"><Form.Item name="days" label="默认使用期限（天）" rules={required}><InputNumber min={60/86400} max={1095}/></Form.Item>
        <Form.Item name="maxDays" label="最长使用期限（天）" dependencies={["days"]} rules={[...required,{validator: async (_,v) => {
          if (v < form.getFieldValue("days")) throw new Error("最长期限不能短于默认期限");
        }}]}><InputNumber min={60/86400} max={1095}/></Form.Item></div>
      {save.error && <Alert type="error" title={save.error.message}/>}
    </Form>
  </Drawer>;
}

/** Accepts only the capacity fields of the selected pool and never echoes stored credentials. */
export function NodeForm({ api, pools, initialPool, node, onClose, onSaved }: FormProps & { pools: Pool[]; initialPool: Pool; node?: RuntimeNode }) {
  const [form] = Form.useForm();
  const poolId = Form.useWatch("poolId", form) ?? initialPool.id;
  const pool = pools.find(p => p.id === poolId) ?? initialPool;
  const locked = node?.configurationLocked || node?.protected;
  const save = useMutation({ mutationFn: (v: Record<string, string | number>) => {
    const { name, poolId, baseUrl, apiKey, workspaceRoot, maxSandboxes, cpuCapacity, memoryCapacityMb, diskCapacityGb } = v;
    return api("/api/runtime/nodes" + (node ? "/" + encodeURIComponent(node.id) : ""), node ? "PATCH" : "POST", {
      name, poolId, ...(baseUrl !== node?.baseUrl ? { baseUrl } : {}), workspaceRoot, ...(apiKey ? { apiKey } : {}),
      ...(pool.mode === "count" ? { maxSandboxes } : { cpuCapacity, memoryCapacityMb, diskCapacityGb }),
    });
  }, onSuccess: onSaved });
  return <Drawer title={node ? "修改节点" : "接入节点"} open size="min(490px,100vw)" onClose={save.isPending ? undefined : onClose}
    footer={<Space wrap><Button disabled={save.isPending} onClick={onClose}>取消</Button><Button type="primary" loading={save.isPending} onClick={() => form.submit()}>{node ? "保存节点" : "接入节点"}</Button></Space>}>
    <Form form={form} layout="vertical" disabled={save.isPending} onFinish={v => save.mutate(v)}
      initialValues={{ poolId: initialPool.id, name: node?.name, baseUrl: node?.baseUrl, workspaceRoot: node?.workspaceRoot ?? "/workspace", maxSandboxes: node?.maxSandboxes ?? 10,
        cpuCapacity: node?.capacity?.cpu ?? 16, memoryCapacityMb: node?.capacity?.memoryMb ?? 32768, diskCapacityGb: node?.capacity?.diskGb ?? 500 }}>
      <Form.Item name="poolId" label="所属资源池" rules={required}><Select disabled={!!node} options={pools.filter(p => !p.protected && (p.active || p.id === node?.poolId)).map(p => ({ value: p.id, label: p.name + " · " + modeText[p.mode] }))}/></Form.Item>
      <Form.Item name="name" label="节点名称" rules={[{required:true, whitespace:true}]}><Input maxLength={120}/></Form.Item>
      <Form.Item name="baseUrl" label="节点连接地址" rules={required}><Input readOnly={locked} placeholder="http://node:8080"/></Form.Item>
      <Form.Item name="apiKey" label="节点 API 密钥" dependencies={["baseUrl"]} rules={[{ validator: async (_,v) => {
        if (!v && (!node || node.baseUrl !== form.getFieldValue("baseUrl"))) throw new Error("接入或更换地址时须输入节点密钥");
      }}]}><Input.Password autoComplete="new-password" placeholder={node ? "留空保持原密钥" : "输入节点接入密钥"}/></Form.Item>
      <Form.Item name="workspaceRoot" label="工作台数据目录" rules={required} extra={locked ? "存在数据、实例或清单未核实，节点地址及数据目录已锁定。" : undefined}><Input readOnly={locked}/></Form.Item>
      {pool.mode === "count" ? <Form.Item name="maxSandboxes" label="分配容量（个）" rules={required} extra="按运行实例数量分配，停止后释放名额。"><InputNumber min={node ? node.allocatedCount : 1} precision={0}/></Form.Item> :
        <><div className="ms-form-grid">{(["cpuCapacity", "memoryCapacityMb", "diskCapacityGb"] as const).map((name,i) =>
          <Form.Item name={name} key={name} label={["CPU（核）","内存（MiB）","存储预留（GiB）"][i]} rules={required}><InputNumber min={i === 0 ? 0.01 : 1} precision={i === 0 ? undefined : 0}/></Form.Item>)}</div>
          <p>容量须覆盖已分配资源及停止、已保留工作台的存储预留。</p></>}
      {save.error && <Alert type="error" title={save.error.message}/>}
    </Form>
  </Drawer>;
}
