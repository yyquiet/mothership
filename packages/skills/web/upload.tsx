import { WorkDrawer } from "@mothership/ui";
import { Alert, Button, Checkbox, Collapse, Empty, Space, Table, Tag, Typography } from "antd";
import { useMutation } from "@tanstack/react-query";
import { useRef, useState, type DragEvent } from "react";
import type { ResourcePageProps } from "@mothership/publications/web";
import { skillArtifactName, type SkillImportResult, type SkillInspection } from "../contracts";
import { byteSize } from "./files";
import { readSkillDrop, selectedSkillFiles, type SkillUploadFile } from "./upload-files";

type Props = {
  api: ResourcePageProps["api"];
  path: string;
  target?: { id: string; name: string; key: string };
  onClose: () => void;
  onUseBatch: () => void;
  onImported: () => void | Promise<void>;
  onOpen: (resourceId: string, draft: boolean) => void;
};

type Package = SkillInspection["packages"][number];
type InspectionRow = { key: string; name: string } & ({ item: Package } | { error: string });
type ResultRow = { name: string; result: SkillImportResult };

function Diff({ diff }: { diff: Package["diff"] }) {
  return <ul className="skill-diff">
    {([
      ["新增", "success", diff.added], ["修改", "warning", diff.changed], ["删除", "error", diff.removed],
    ] as const).flatMap(([label, color, paths]) => paths.map((path) => <li key={path}><Tag color={color}>{label}</Tag><code>{path}</code></li>))}
  </ul>;
}

const resultsText = { created: "已创建草稿", updated: "已覆盖草稿", unchanged: "内容相同", failed: "导入失败" } as const;

/** Inspects complete folders or ZIPs and imports only explicitly selected packages as drafts. */
export function SkillUploadDrawer({ api, path, target, onClose, onUseBatch, onImported, onOpen }: Props) {
  const directory = useRef<HTMLInputElement>(null);
  const archive = useRef<HTMLInputElement>(null);
  const [selection, setSelection] = useState<string[]>([]);
  const [source, setSource] = useState<SkillUploadFile[]>([]);
  const [preview, setPreview] = useState<SkillInspection>();
  const [results, setResults] = useState<ResultRow[]>([]);
  const [showResults, setShowResults] = useState(false);
  const [reading, setReading] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [readError, setReadError] = useState<string>();
  const [retryNames, setRetryNames] = useState<string[]>();
  const inspect = useMutation({
    mutationFn: async ({ files }: { files: SkillUploadFile[]; names?: string[] }) => {
      const data = new FormData();
      data.append("paths", JSON.stringify(files.map(({ path }) => path)));
      for (const { file } of files) data.append("files", file);
      const query = target ? "?" + new URLSearchParams({ target: target.id }) : "";
      const response = await fetch(path + "/inspect" + query, { method: "POST", credentials: "same-origin", body: data });
      if (!response.ok) {
        const body = await response.json().catch(() => null) as { error?: string; message?: string } | null;
        throw new Error(body?.error ?? body?.message ?? "上传检查失败（" + response.status + "）");
      }
      return await response.json() as SkillInspection;
    },
    onSuccess: (record, { names }) => {
      const packages = record.packages.filter(({ name }) => !names || names.includes(name));
      if (names) setResults((previous) => previous.map((row) => {
        const item = packages.find(({ name }) => name === row.name);
        return row.result.status === "failed" && item?.unchanged && item.existing
          ? { name: row.name, result: { status: "unchanged", id: item.id, resourceId: item.existing.id } }
          : row;
      }));
      setSelection(packages.filter(({ unchanged }) => !unchanged).map(({ id }) => id));
      setPreview({ ...record, packages, failures: record.failures.filter(({ name }) => !names || names.includes(name)) });
      setShowResults(!!names && names.every((name) => packages.some((item) => item.name === name && item.unchanged)));
      save.reset();
    },
  });
  const save = useMutation({
    mutationFn: ({ uploadId, ids }: { uploadId: string; ids: string[] }) =>
      api<{ results: SkillImportResult[] }>(`${path}/import`, "POST", { uploadId, selections: ids.map((id) => ({ id })) }),
    onSuccess: async ({ results: response }) => {
      const found = new Map(preview?.packages.map(({ id, name }) => [id, name]));
      setResults((previous) => {
        const merged = new Map(previous.map((row) => [row.name, row]));
        for (const result of response) {
          const name = found.get(result.id);
          if (name) merged.set(name, { name, result });
        }
        return [...merged.values()];
      });
      setShowResults(true);
      if (response.some(({ status }) => status === "created" || status === "updated")) await onImported();
    },
  });
  const busy = reading || inspect.isPending || save.isPending;
  const failed = results.filter(({ result }) => result.status === "failed");
  const successful = results.filter(({ result }) => result.status !== "failed");
  const firstDraft = results.find(({ result }) => result.status === "created" || result.status === "updated");
  const mustReinspect = save.isError || failed.some(({ result }) => result.status === "failed" && result.reinspectionRequired);
  const canInspect = source.length > 0;
  const error = readError ?? inspect.error?.message ?? save.error?.message;
  const rows: InspectionRow[] = [
    ...(preview?.packages.map((item) => ({ key: item.id, name: item.name, item })) ?? []),
    ...(preview?.failures.map(({ name, error }, index) => ({ key: `invalid:${index}`, name, error })) ?? []),
  ];

  function choose(files: SkillUploadFile[], message?: string) {
    setRetryNames(undefined);
    setPreview(undefined);
    setResults([]);
    setShowResults(false);
    setSource(files);
    setReadError(message);
    inspect.reset();
    save.reset();
  }
  async function drop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragging(false);
    if (busy) return;
    setReading(true);
    setReadError(undefined);
    try {
      const files = await readSkillDrop(Array.from(event.dataTransfer.items), Array.from(event.dataTransfer.files));
      choose(files, files.length ? undefined : "没有读取到文件。请选择完整文件夹或 ZIP。");
    }
    catch { setReadError("无法读取拖入的文件夹。请使用选择文件夹或选择 ZIP。"); }
    finally { setReading(false); }
  }
  function retry() {
    if (!preview || !failed.length) return;
    const names = failed.map(({ name }) => name);
    setRetryNames(names);
    if (mustReinspect) inspect.mutate({ files: source, names });
    else save.mutate({ uploadId: preview.uploadId, ids: failed.map(({ result }) => result.id) });
  }
  function openResult(result: SkillImportResult) {
    if (result.status === "failed") return;
    onOpen(result.resourceId, result.status !== "unchanged");
  }

  return <WorkDrawer open submitting={busy} dirty={source.length > 0 && !showResults} title={target ? "上传覆盖 · " + target.name : "上传 Skill · 单个或批量"}
    size={900} onClose={onClose} footer={(close) => [
      <Button key="close" disabled={busy} onClick={close}>{showResults ? "完成" : "取消"}</Button>,
      ...(!showResults && preview ? [
        <Button key="import" type="primary" disabled={!selection.length || inspect.isPending} loading={save.isPending}
          onClick={() => save.mutate({ uploadId: preview.uploadId, ids: selection })}>导入所选为草稿（{selection.length}）</Button>,
      ] : !showResults && canInspect ? [
        <Button key="inspect" type="primary" disabled={reading} loading={inspect.isPending} onClick={() => inspect.mutate({ files: source })}>上传并检查</Button>,
      ] : []),
      ...(showResults && failed.length ? [<Button key="retry" disabled={reading} loading={inspect.isPending || save.isPending}
        onClick={retry}>{mustReinspect ? "仅复查失败项" : "仅重试失败项"}</Button>] : []),
      ...(showResults && firstDraft ? [<Button key="open" type="primary" disabled={busy}
        onClick={() => openResult(firstDraft.result)}>查看已导入草稿</Button>] : []),
    ]}>
    <Space orientation="vertical" className="ms-full-width" size={16}>
      <input hidden type="file" ref={(node) => { directory.current = node; node?.setAttribute("webkitdirectory", ""); }}
        onChange={(event) => { const files = selectedSkillFiles(Array.from(event.target.files ?? [])); if (files.length) choose(files); event.target.value = ""; }}/>
      <input hidden type="file" ref={archive} accept=".zip,application/zip"
        onChange={(event) => { const files = selectedSkillFiles(Array.from(event.target.files ?? [])); if (files.length) choose(files); event.target.value = ""; }}/>
      {!preview && !showResults && <div className="skill-dropzone" data-dragging={dragging} aria-label="拖放 Skill 文件夹或 ZIP"
        onDragOver={(event) => { event.preventDefault(); if (!busy) setDragging(true); }}
        onDragLeave={(event) => { if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setDragging(false); }}
        onDrop={(event) => { void drop(event); }}>
        <span className="skill-drop-mark" aria-hidden="true"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
          <path d="M12 16V4m-5 5 5-5 5 5M4 15v5h16v-5" strokeLinecap="round" strokeLinejoin="round"/></svg></span>
        <Typography.Text strong>拖入 Skill 文件夹或 ZIP</Typography.Text>
        <Typography.Text type="secondary">{target ? `仅接受制品名为 ${skillArtifactName(target.key, target.id)} 的一个完整包。` : "支持单个 Skill 或包含多个 Skill 的父目录。"} 每包根目录必须有 SKILL.md。</Typography.Text>
        <Space wrap>
          <Button disabled={busy} onClick={() => directory.current?.click()}>选择文件夹</Button>
          <Button disabled={busy} onClick={() => archive.current?.click()}>选择 ZIP</Button>
        </Space>
        {canInspect && <Typography.Text className="skill-break">{source[0]!.path.split("/")[0]} · {source.length} 个文件 · {byteSize(source.reduce((sum, { file }) => sum + file.size, 0))}</Typography.Text>}
      </div>}
      {!preview && !showResults && <Collapse ghost items={[{ key: "limits", label: "查看上传格式和大小限制", children: <Typography.Text type="secondary">
        每次最多 50 个 Skill、200 MiB，每包最多 1,000 个文件、50 MiB，单文件最多 20 MiB。ZIP 按解压后大小计算。禁止越界路径、符号链接和路径冲突。
      </Typography.Text> }]}/>}
      {error && <Alert type="error" showIcon title={error} action={target && error.includes("批量上传") ? <Button size="small" onClick={onUseBatch}>去批量上传</Button> : undefined}/>}
      {showResults && <>
        <div className="skill-section-heading"><Typography.Title level={5}>导入结果</Typography.Title><Typography.Text type="secondary">{successful.length} 个成功 · {failed.length} 个失败</Typography.Text></div>
        <Table<ResultRow> rowKey="name" size="small" pagination={false} dataSource={results} scroll={{ x: 550 }} columns={[
          { title: "Skill / 标识", dataIndex: "name", width: 165 },
          { title: "结果", width: 130, render: (_, { result }) => <Tag color={result.status === "failed" ? "error" : result.status === "unchanged" ? "default" : "success"}>{resultsText[result.status]}</Tag> },
          { title: "说明", render: (_, { result }) => result.status === "failed" ? <span className="skill-break">{result.error}{result.reinspectionRequired && "。重新检查后，请核对新差异再导入。"}</span> :
            <span>{result.status === "created" ? "新资源默认无授权，尚未发布。" : result.status === "updated" ? "当前发布和授权保持原状。" : "没有写入新的草稿。"} <Button type="link" size="small" onClick={() => openResult(result)}>{result.status === "unchanged" ? "查看资源" : "查看草稿"}</Button></span> },
        ]}/>
      </>}
      {preview && !showResults && <>
        <div className="skill-section-heading"><Typography.Title level={5}>{retryNames ? "复查失败项" : "识别结果"}</Typography.Title>
          <Space wrap><Typography.Text type="secondary">已选 {selection.length} 个可导入的 Skill</Typography.Text>
            <Button size="small" disabled={busy} onClick={() => choose([])}>重新选择</Button></Space></div>
        {retryNames && <Alert type="info" showIcon title={`已保留 ${successful.length} 个成功项。这次只显示失败项的新检查结果。`}/>}
        {preview.packages.some(({ existing, unchanged }) => existing && !unchanged) &&
          <Alert type="warning" showIcon title="覆盖会替换整个草稿包" description="新包缺少的旧文件将在草稿中删除。当前发布、历史版本和授权不受影响。"/>}
        <Table<InspectionRow> rowKey="key" size="small" pagination={false} dataSource={rows} scroll={{ x: 760 }}
          locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="没有可导入的 Skill"/> }} columns={[
            { title: "导入", width: 70, render: (_, row) => <Checkbox aria-label={`导入 ${row.name}`} disabled={busy || !("item" in row) || row.item.unchanged}
              checked={selection.includes(row.key)} onChange={(event) => setSelection((chosen) => event.target.checked ? [...chosen, row.key] : chosen.filter((id) => id !== row.key))}/> },
            { title: "名称 / 标识", width: 145, render: (_, { name }) => <Typography.Text strong className="skill-break">{name}</Typography.Text> },
            { title: "文件", width: 105, render: (_, row) => "item" in row ? `${row.item.manifest.files.length} 个 · ${byteSize(row.item.manifest.totalBytes)}` : "—" },
            { title: "处理方式", width: 147, render: (_, row) => "item" in row ? <>
              <Tag color={row.item.unchanged ? "default" : row.item.existing ? "warning" : "success"}>{row.item.unchanged ? "内容相同" : row.item.existing ? "覆盖已有草稿" : "新建资源"}</Tag>
              {!row.item.unchanged && <small className="ms-cell-note">{row.item.existing?.hasDraft ? "将替换待发布内容" : row.item.existing ? "写入新的草稿" : "默认无授权"}</small>}
            </> : "不导入" },
            { title: "校验 / 文件差异", render: (_, row) => "item" in row ? <>
              <Tag color="success">校验通过</Tag>
              {!row.item.unchanged && <Collapse className="skill-diff-panel" ghost items={[{ key: row.key,
                label: `新增 ${row.item.diff.added.length} · 修改 ${row.item.diff.changed.length} · 删除 ${row.item.diff.removed.length}`, children: <Diff diff={row.item.diff}/> }]}
                defaultActiveKey={rows.length === 1 && !!row.item.existing ? [row.key] : []}/>}
            </> : <><Tag color="error">校验失败</Tag><div className="skill-break">{row.error}</div><small className="ms-cell-note">修正源文件后重新上传。</small></> },
          ]}/>
        {save.isError && <Button disabled={busy} onClick={() => inspect.mutate({ files: source, names: retryNames })}>重新检查差异</Button>}
      </>}
    </Space>
  </WorkDrawer>;
}
