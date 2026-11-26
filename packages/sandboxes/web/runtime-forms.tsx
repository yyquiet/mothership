import { Alert, Form, Input, InputNumber, Modal, Select, Tag } from "antd";
import { useMutation } from "@tanstack/react-query";
import { modeText, type Api, type Pool, type RuntimeNode } from "./types";
import { runtimePages, type RuntimePageKind } from "./runtime-config";

const required = [{ required: true, message: "请填写此项" }];
type FormProps = { api: Api; kind: RuntimePageKind; onClose: () => void; onSaved: () => void };

/** Edits a pool's mutable labels and lease policy; purpose and scheduling mode stay fixed. */
export function PoolForm({ api, kind, pool, onClose, onSaved }: Omit<FormProps, "onSaved"> & { pool?: Pool; onSaved: (pool: Pool) => void }) {
  const view = runtimePages[kind];
  const [form] = Form.useForm();
  const initialLease = pool?.defaultLeaseSeconds ?? view.lease, initialMax = pool?.maxLeaseSeconds ?? view.maxLease;
  const initialUnit = initialLease % 86400 === 0 && initialMax % 86400 === 0 ? 86400 : initialLease % 3600 === 0 && initialMax % 3600 === 0 ? 3600 : 60;
  const unit = Form.useWatch("unit", form) ?? initialUnit;
  const unitName = unit === 86400 ? "天" : unit === 3600 ? "小时" : "分钟";
  const save = useMutation({ mutationFn: (v: { name: string; mode: string; tags: string[]; lease: number; maxLease: number; unit: number }) =>
    api<Pool>(view.base + "/pools" + (pool ? "/" + encodeURIComponent(pool.id) : ""), pool ? "PATCH" : "POST", {
      name: v.name.trim(), ...(pool ? {} : { mode: v.mode }),
      tags: v.tags.map(tag => tag.normalize("NFKC").trim()),
      defaultLeaseSeconds: Math.round(v.lease * v.unit), maxLeaseSeconds: Math.round(v.maxLease * v.unit),
    }), onSuccess: onSaved });
  return <Modal title={pool ? "修改资源池" : "新建资源池"} open width={490} onCancel={save.isPending ? undefined : onClose}
    okText={pool ? "保存" : "创建资源池"} onOk={() => form.submit()} confirmLoading={save.isPending}
    cancelButtonProps={{ disabled: save.isPending }} styles={{ body: { maxHeight: "calc(100dvh - 210px)", overflowY: "auto" } }}>
    <Form form={form} layout="vertical" disabled={save.isPending} onFinish={v => save.mutate(v)}
      initialValues={{ name: pool?.name, mode: pool?.mode ?? "resources", tags: pool?.tags.filter(t => t !== view.tag) ?? [], unit: initialUnit, lease: initialLease / initialUnit, maxLease: initialMax / initialUnit }}>
      <Form.Item name="name" label="资源池名称" rules={[{ required: true, whitespace: true }]}><Input maxLength={120}/></Form.Item>
      <Form.Item label="用途"><Tag>{view.purpose}</Tag><small className="ms-cell-note">用途由当前管理页确定，不可切换。</small></Form.Item>
      <Form.Item name="mode" label="调度模式" rules={required} extra={pool ? "调度模式创建后不可修改。" : undefined}>
        <Select disabled={!!pool} options={Object.entries(modeText).map(([value,label]) => ({ value,label }))}/>
      </Form.Item>
      <Form.Item name="tags" label="自定义标签" extra="输入后按 Enter 添加，可组合环境、地域等分类；usage: 为系统保留前缀。"
        rules={[{ validator: async (_, tags: string[] = []) => {
          if (tags.length > 31) throw new Error("最多添加 31 个自定义标签。");
          for (const tag of tags) {
            const value = tag.normalize("NFKC").trim();
            if (!value || value.length > 64) throw new Error("标签需为 1 至 64 个字符。");
            if (value.toLowerCase() === "usage" || value.toLowerCase().startsWith("usage:")) throw new Error("usage: 为系统保留前缀，不能作为自定义标签。");
          }
        } }]}>
        <Select mode="tags" open={false} tokenSeparators={[",", "，"]} placeholder="例如 env:prod" aria-label="自定义标签"/>
      </Form.Item>
      <Form.Item name="unit" label="时间单位" rules={required}><Select options={[{ value:60,label:"分钟" },{ value:3600,label:"小时" },{ value:86400,label:"天" }]}
        onChange={(next: number) => form.setFieldsValue({ lease: form.getFieldValue("lease") * unit / next, maxLease: form.getFieldValue("maxLease") * unit / next })}/></Form.Item>
      <div className="ms-form-grid">
        <Form.Item name="lease" label={"默认使用期限（" + unitName + "）"} rules={required}><InputNumber min={60/unit} max={94608000/unit}/></Form.Item>
        <Form.Item name="maxLease" label={"最长使用期限（" + unitName + "）"} dependencies={["lease"]} rules={[...required,{ validator: async (_,v) => {
          if (v < form.getFieldValue("lease")) throw new Error("最长期限不能短于默认期限");
        } }]}><InputNumber min={60/unit} max={94608000/unit}/></Form.Item>
      </div>
      {save.error && <Alert type="error" title={save.error.message}/>}
    </Form>
  </Modal>;
}

/** Edits node configuration while retaining ordinary data-location and capacity safety constraints. */
export function NodeForm({ api, kind, pools, initialPool, node, onClose, onSaved }: FormProps & { pools: Pool[]; initialPool: Pool; node?: RuntimeNode }) {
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
  return <Modal title={node ? "修改节点" : "接入节点"} open width={520} onCancel={save.isPending ? undefined : onClose}
    okText={node ? "保存节点" : "接入节点"} onOk={() => form.submit()} confirmLoading={save.isPending}
    cancelButtonProps={{ disabled: save.isPending }} styles={{ body: { maxHeight: "calc(100dvh - 210px)", overflowY: "auto" } }}>
    <Form form={form} layout="vertical" disabled={save.isPending} onFinish={v => save.mutate(v)}
      initialValues={{ poolId: initialPool.id, name: node?.name, baseUrl: node?.baseUrl, workspaceRoot: node?.workspaceRoot ?? "/workspace", maxSandboxes: node?.maxSandboxes ?? 10,
        cpuCapacity: node?.capacity?.cpu ?? 16, memoryCapacityMb: node?.capacity?.memoryMb ?? 32768, diskCapacityGb: node?.capacity?.diskGb ?? 500 }}>
      <Form.Item name="poolId" label="所属资源池" rules={required}><Select disabled={!!node}
        options={pools.filter(p => p.active || p.id === node?.poolId).map(p => ({ value:p.id,label:p.name + " · " + modeText[p.mode] }))}/></Form.Item>
      <Form.Item name="name" label="节点名称" rules={[{required:true,whitespace:true}]}><Input maxLength={120}/></Form.Item>
      <Form.Item name="baseUrl" label="节点连接地址" rules={required}><Input readOnly={locked} placeholder="http://node:8080"/></Form.Item>
      <Form.Item name="apiKey" label="节点 API 密钥" dependencies={["baseUrl"]} rules={[{ validator: async (_,v) => {
        if (!v && (!node || node.baseUrl !== form.getFieldValue("baseUrl"))) throw new Error("接入或更换地址时须输入节点密钥");
      } }]}><Input.Password autoComplete="new-password" placeholder={node ? "留空保持原密钥" : "输入节点接入密钥"}/></Form.Item>
      <Form.Item name="workspaceRoot" label={kind === "workspace" ? "工作台数据目录" : "节点数据根目录"} rules={required}
        extra={locked ? "存在数据、实例或清单未核实，节点地址及数据目录已锁定。" : undefined}><Input readOnly={locked}/></Form.Item>
      {pool.mode === "count" ? <Form.Item name="maxSandboxes" label="分配容量（个）" rules={required} extra="按运行实例数量分配。">
        <InputNumber min={node ? node.allocatedCount : 1} precision={0}/>
      </Form.Item> : <><div className="ms-form-grid">{(["cpuCapacity","memoryCapacityMb","diskCapacityGb"] as const).map((name,i) =>
        <Form.Item name={name} key={name} label={["CPU（核）","内存（MiB）","存储预留（GiB）"][i]} rules={required}>
          <InputNumber min={i === 0 ? 0.01 : 1} precision={i === 0 ? undefined : 0}/>
        </Form.Item>)}</div><p>容量须覆盖已分配资源及已有数据的存储预留。</p></>}
      {save.error && <Alert type="error" title={save.error.message}/>}
    </Form>
  </Modal>;
}
