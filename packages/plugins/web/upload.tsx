import { newRequestId } from "@mothership/api/client";
import { DependencyWarnings, OrganizationScope } from "@mothership/publications/web";
import { ArrowUpOutlined, CheckOutlined, ReloadOutlined, WorkDrawer, type BrowserApi } from "@mothership/ui";
import { useMutation } from "@tanstack/react-query";
import { Alert, Button, Checkbox, Input, Modal, Space, Tag, Typography } from "antd";
import { useRef, useState } from "react";
import { pluginComponentCount } from "../components";
import type { PluginUploadPreview } from "../contracts";
import { pluginDisplayFields } from "./localization";
import { formatPluginBytes } from "./files";
import { pluginAdminApi } from "./resource";
import { inspectPlugins, publishPlugins, remainingUploads, retryableUpload, uploadSelection, type UploadItem } from "./upload-queue";

function characterLimit(max: number) {
  return { max, strategy: (value: string) => Array.from(value).length,
    exceedFormatter: (value: string) => Array.from(value).slice(0, max).join("") };
}

function Scope({ api, current }: { api: BrowserApi; current: PluginUploadPreview["current"] }) {
  return current ? <>{current.enabled ? "已启用" : "已停用"} · <OrganizationScope api={api}
    organizationIds={current.organizationIds} userIds={current.userIds}/></> : <>已停用 · 未授权</>;
}

function UpdateImpact({ current }: { current: PluginUploadPreview["current"] }) {
  return current?.enabled && current.withdrawnAt ? <Typography.Text type="warning">
    当前版本已下架，发布后新版本将对符合授权的成员可见。
  </Typography.Text> : null;
}

function PreviewFields({ item, disabled, update }: {
  item: UploadItem; disabled: boolean; update: (item: UploadItem) => void;
}) {
  const { preview, key, name, notes } = item;
  if (!preview) return null;
  const { definition } = preview;
  const { description } = pluginDisplayFields(definition);
  const invalid = !name.trim() || Array.from(name.trim()).length > 120;
  return <div className="plugin-upload-fields">
    <dl>
      <dt>插件包</dt><dd>{item.file.name}</dd>
      {description && <><dt>插件说明</dt><dd>{description}</dd></>}
      <dt>包含组件</dt><dd>{definition.components?.items.map(row => row.name).join("、") || pluginComponentCount(definition.components)}</dd>
      <dt>企业资源</dt><dd>{definition.dependencies.map(row =>
        <div key={row.kind + row.resourceId}>{row.kind} · {row.resourceId} · {row.versionId}</div>)}
        {!definition.dependencies.length && "无固定依赖"}</dd>
    </dl>
    <details><summary>兼容范围与文件摘要</summary>
      <div>DSH {definition.dshRange} · {definition.files.length} 个文件 · {definition.bundledDependencies.length} 个随包依赖</div>
      <code>SHA-256　{definition.sha256}</code>
      <small className="ms-cell-note">预览有效期至 {new Date(preview.expiresAt).toLocaleString("zh-CN")}</small>
    </details>
    <label htmlFor={key}>展示名称</label>
    <Input id={key} disabled={disabled} value={name} count={characterLimit(120)} status={invalid ? "error" : undefined}
      onChange={e => update({ ...item, name: e.target.value })}/>
    {invalid && <Typography.Text type="danger">请填写 1 至 120 个字符的名称。</Typography.Text>}
    <label htmlFor={key + "-notes"}>更新说明（选填）</label>
    <Input.TextArea id={key + "-notes"} disabled={disabled} rows={2} value={notes} count={characterLimit(2000)}
      onChange={e => update({ ...item, notes: e.target.value })}/>
  </div>;
}

function UploadRow({ api, item, duplicate, busy, update, remove, replace }: {
  api: BrowserApi; item: UploadItem; duplicate: boolean; busy: boolean; update: (item: UploadItem) => void;
  remove: () => void; replace: (file: File, keepEdits?: boolean) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const replacement = useRef<HTMLInputElement>(null);
  const { preview, file, checked, retryInput } = item;
  const issue = duplicate ? "同一批次包含相同包名，请仅保留一个版本。" : item.issue;
  const label = item.name.trim() || file.name;
  return <article>
    <div className="plugin-upload-line">
      <div>
        <div className="plugin-section-heading">
          <Checkbox aria-label={"选择" + label} disabled={busy || !!issue || !preview} checked={!!preview && !issue && checked}
            onChange={e => update({ ...item, checked: e.target.checked })}><strong>{label}</strong></Checkbox>
          {preview && <Typography.Text type="secondary">{preview.current && "v" + preview.current.packageVersion + " → "}v{preview.definition.packageVersion}</Typography.Text>}
          {issue ? <Tag color="error">检查失败</Tag> : !preview ? <Tag>检查中</Tag>
            : preview.current ? <Tag color="warning">更新</Tag> : <Tag color="success">首次发布</Tag>}
        </div>
        <div className="ms-cell-note plugin-upload-note">{preview && preview.definition.packageName + " · "}{duplicate && file.name + " · "}{formatPluginBytes(file.size)}</div>
        {preview?.current && <div className="ms-cell-note plugin-upload-note">
          保留启停状态与授权 · <Scope api={api} current={preview.current}/>
          <div><UpdateImpact current={preview.current}/></div>
        </div>}
      </div>
      <Space size={8} wrap>
        {item.issue && !duplicate && <>
          <input ref={replacement} hidden type="file" accept=".tgz" onChange={e => { if (e.target.files?.[0]) replace(e.target.files[0]); }}/>
          <Button type="link" disabled={busy} onClick={() => replace(file, true)}>重新检查</Button>
          <Button type="link" disabled={busy} onClick={() => replacement.current?.click()}>更换文件</Button>
        </>}
        {preview && !item.issue && <Button type="link" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? "收起" : retryInput || duplicate ? "查看" : "查看与编辑"}
        </Button>}
        <Button type="link" disabled={busy} aria-label={"移除" + file.name} onClick={remove}>移除</Button>
      </Space>
    </div>
    {issue && <div className="plugin-upload-note"><Typography.Text type="danger">{issue}</Typography.Text></div>}
    {retryInput && <Typography.Text type="warning">发布结果待确认。再次提交会使用原内容核对回执。</Typography.Text>}
    <DependencyWarnings warnings={preview?.dependencyWarnings}/>
    {expanded && !item.issue && <PreviewFields item={item} disabled={busy || !!retryInput || duplicate} update={update}/>}
  </article>;
}

function PublishConfirmation({ selected, skipped, cancel, confirm }: {
  selected: UploadItem[]; skipped: number; cancel: () => void; confirm: () => void;
}) {
  const updates = selected.filter(item => item.preview?.current).length;
  return <Modal open className="plugin-break plugin-review-modal" title={`确认直接发布 ${selected.length} 个插件？`}
    onCancel={cancel} cancelText="取消" onOk={confirm} okText="确认发布">
    本次将跳过投稿审核，请确认以下插件来源可信。
    <div className="plugin-upload-summary">
      {selected.map(({ key, name, preview }) => preview && <div className="plugin-upload-line" key={key}>
        <div><strong>{name.trim()}</strong><small className="ms-cell-note">{preview.definition.packageName}</small></div>
        <span>v{preview.definition.packageVersion} · {preview.current ? "更新" : "首发"}</span>
        <UpdateImpact current={preview.current}/>
        <DependencyWarnings warnings={preview.dependencyWarnings}/>
      </div>)}
    </div>
    {updates < selected.length && <div>{selected.length - updates} 个新插件默认停用、未授权。</div>}
    {updates > 0 && <div>{updates} 个更新保留原授权及插件启停状态。</div>}
    {skipped > 0 && <div>其余 {skipped} 个将跳过。</div>}
  </Modal>;
}

/** One confirmation covers only the selected previews. Each package receives its own immutable receipt. */
export function PluginUploadDrawer({ api, onClose, onPublished }: {
  api: BrowserApi; onClose: () => void; onPublished: () => void;
}) {
  const [items, setItems] = useState<UploadItem[]>([]);
  const [dialog, setDialog] = useState<"publish" | "clear">();
  const [results, setResults] = useState(false);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const chooser = useRef<HTMLInputElement>(null);
  const running = useRef(false);
  // Preserve the account query client's session and permission recovery on individual failures.
  const transport = pluginAdminApi(api);
  const upload = useMutation({ mutationFn: transport.upload, gcTime: 0, retry: false, networkMode: "always" });
  const release = useMutation({ mutationFn: (args: Parameters<typeof transport.publishUpload>) => transport.publishUpload(...args),
    gcTime: 0, retry: false, networkMode: "always" });
  const { duplicate, selectable, valid, selected, canPublish } = uploadSelection(items);
  const count = items.length;
  const done = items.filter(item => item.result?.status === "published").length;
  const failed = items.filter(item => item.result?.status === "failed").length;
  const skipped = count - done - failed;
  const summary = `已发布 ${done} 个插件` + (failed ? `，${failed} 个未完成` : "") + (skipped ? `，${skipped} 个已跳过` : "");

  function update(next: UploadItem) {
    setItems(previous => previous.map(item => item.key === next.key ? next : item));
  }

  async function run(task: () => Promise<void>) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try { await task(); }
    finally { running.current = false; setBusy(false); }
  }

  function add(files: File[], replace?: UploadItem, keepEdits = false) {
    if (!files.length || dialog) return;
    void run(async () => {
      const added = files.map(file => ({ key: newRequestId(), file, name: keepEdits && replace ? replace.name : "",
        notes: keepEdits && replace ? replace.notes : "", checked: false }));
      setItems(replace ? items.map(row => row === replace ? added[0] : row) : [...items, ...added]);
      await inspectPlugins(upload.mutateAsync, added, update);
      upload.reset();
    });
  }

  function publish(retry: boolean) {
    void run(async () => {
      setDialog(undefined);
      setResults(true);
      await publishPlugins((id, input) => release.mutateAsync([id, input]), items, update, retry);
      release.reset();
      onPublished();
    });
  }

  return <WorkDrawer open title={results ? "发布结果" : "上传插件"} size={760}
    className={results ? "plugin-upload plugin-upload-results" : "plugin-upload"} onClose={onClose}
    dirty={count > done} submitting={busy} navigationConfirming={!!dialog} keyboard={!dialog} mask={{ closable: !dialog && !busy }}
    footer={close => results ? <>
      {!busy && count > done && <Button onClick={() => { setItems(remainingUploads(items)); setResults(false); }}>处理剩余插件</Button>}
      {!busy && items.some(retryableUpload) && <Button icon={<ReloadOutlined/>} onClick={() => publish(true)}>重试失败项</Button>}
      <Button type="primary" disabled={busy} onClick={close}>{busy ? "发布中…" : "返回插件列表"}</Button>
    </> : <>
      <span className="plugin-upload-total">已选 {selected.length} 个，共 {count} 个</span>
      <Button disabled={busy} onClick={close}>取消</Button>
      <Button type="primary" disabled={busy || !canPublish} onClick={() => setDialog("publish")}>
        {busy ? "检查中…" : selected.length ? `发布所选（${selected.length}）` : "发布所选"}
      </Button>
    </>}>
    <div className="plugin-list-panel">
      {results ? <>
        <Alert showIcon role="status" type={busy ? "info" : failed ? "warning" : "success"} title={busy ? "正在逐包发布，请勿重复操作。" : summary}
          description={!busy && (done ? "已发布的版本已保存。请返回插件列表，按需单独授权和上架。" : "请查看各插件的发布结果。")}/>
        <div className="plugin-upload-list">{items.map(item => {
          const { result, preview } = item;
          return <article className="plugin-upload-line" key={item.key}>
            <div><strong>{item.name.trim() || item.file.name}</strong> {preview && "v" + preview.definition.packageVersion}
              <small className="ms-cell-note">{preview?.definition.packageName}</small>
              {result?.status === "published" && preview ? <Scope api={api} current={preview.current}/>
                : result?.status === "failed" ? <Typography.Text type="danger">{result.message}
                  {result.recovery === "verify" && " 可重试以核对原发布回执。"}
                  {result.recovery === "recheck" && " 请从「处理剩余插件」继续。"}
                </Typography.Text>
                : !result && !busy && (item.issue || (duplicate(item) ? "同批包名重复" : "未勾选"))}
            </div>
            {result?.status === "published" ? <Tag color="success">已发布</Tag>
              : result?.status === "failed" ? <Tag color="error">{result.recovery === "verify" ? "结果待确认" : "发布失败"}</Tag>
              : <Tag>{busy ? result ? "发布中" : "等待处理" : "已跳过"}</Tag>}
          </article>;
        })}</div>
      </> : <>
        {!count && <Alert type="info" showIcon title="仅上传你信任的插件" description="系统逐包检查内容和兼容性。确认后直接发布，无需投稿审核。"/>}
        <input hidden ref={chooser} type="file" multiple accept=".tgz" onChange={event => {
          add(Array.from(event.target.files ?? []));
          event.target.value = "";
        }}/>
        <div onDragOver={e => { e.preventDefault(); if (!busy) setDragging(true); }} onDragLeave={() => setDragging(false)}
          onDrop={e => { e.preventDefault(); setDragging(false); add(Array.from(e.dataTransfer.files)); }}>
          <Button type="dashed" block className="plugin-upload-drop" data-compact={!!count} data-dragging={dragging}
            disabled={busy} icon={<ArrowUpOutlined/>} onClick={() => chooser.current?.click()}>
            <span><strong>{count ? "继续添加插件包" : "点击选择或拖入多个插件包"}</strong>
              <small className="ms-cell-note">支持多选 .tgz 文件，单包上限默认为 100 MiB</small></span>
          </Button>
        </div>
        {count > 0 && <>
          <div className="plugin-upload-line" role="status"><strong>插件包列表（{count}）</strong>
            <Space wrap><Typography.Text type="success"><CheckOutlined/> {valid.length} 个通过</Typography.Text>
              {busy ? "检查中…" : count > valid.length && <Typography.Text type="danger">{count - valid.length} 个失败</Typography.Text>}
            </Space>
          </div>
          <div className="plugin-upload-list">
            <div className="plugin-upload-line">
              <Checkbox checked={!!valid.length && selected.length === valid.length} indeterminate={!!selected.length && selected.length < valid.length}
                disabled={busy || !valid.length} onChange={e => setItems(items.map(item => selectable(item) ? { ...item, checked: e.target.checked } : item))}>
                全选检查通过的插件
              </Checkbox>
              <Button type="link" disabled={busy} onClick={() => setDialog("clear")}>清空列表</Button>
            </div>
            {items.map(item => <UploadRow key={item.key} api={api} item={item} duplicate={duplicate(item)} busy={busy} update={update}
              remove={() => setItems(items.filter(row => row !== item))} replace={(file, keep) => add([file], item, keep)}/>)}
          </div>
        </>}
        <Alert type="info" showIcon title="首次发布后保持停用、未授权，需在列表中单独授权和上架。更新已有插件时，保留启停状态和授权范围。"/>
      </>}
    </div>
    {dialog === "publish" && <PublishConfirmation selected={selected} skipped={count - selected.length}
      cancel={() => setDialog(undefined)} confirm={() => publish(false)}/>}
    {dialog === "clear" && <Modal open title="清空列表？" onCancel={() => setDialog(undefined)} cancelText="取消" okText="清空"
      okButtonProps={{ danger: true }} onOk={() => { setItems([]); setDialog(undefined); }}>已选插件包和填写的内容将被清除。</Modal>}
  </WorkDrawer>;
}
