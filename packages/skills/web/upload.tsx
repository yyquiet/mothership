import { Alert, Button, Checkbox, Collapse, Empty, Modal, Space, Tag, Typography } from "antd";
import { useMutation } from "@tanstack/react-query";
import { useRef, useState } from "react";
import type { ResourcePageProps } from "@mothership/publications/web";
import type { SkillImportResult, SkillInspection } from "../contracts";
import { byteSize } from "./files";

type Props = {
  api: ResourcePageProps["api"];
  path: string;
  target?: { id: string; name: string };
  onClose: () => void;
  onImported: (result: SkillImportResult[]) => void | Promise<void>;
};

function Diff({ diff }: { diff: SkillInspection["packages"][number]["diff"] }) {
  return <ul className="skill-diff">
    {([
      ["新增", "success", diff.added], ["修改", "warning", diff.changed], ["删除", "error", diff.removed],
    ] as const).flatMap(([label, color, paths]) => paths.map((path) => <li key={path}><Tag color={color}>{label}</Tag><code>{path}</code></li>))}
  </ul>;
}

const resultsText = { created: "已创建草稿", updated: "已覆盖草稿", unchanged: "内容相同", failed: "导入失败" } as const;

/** Lets an administrator inspect a complete upload, then choose packages to import as drafts. */
export function SkillUploadModal({ api, path, target, onClose, onImported }: Props) {
  const directory = useRef<HTMLInputElement>(null);
  const archive = useRef<HTMLInputElement>(null);
  const [selection, setSelection] = useState<string[]>([]);
  const [candidate, setCandidate] = useState<{ name: string; files: File[] }>();
  const [preview, setPreview] = useState<SkillInspection>();
  const [results, setResults] = useState<SkillImportResult[]>();
  const inspect = useMutation({
    mutationFn: async (files: File[]) => {
      const data = new FormData();
      data.append("paths", JSON.stringify(files.map((file) => file.webkitRelativePath || file.name)));
      for (const file of files) data.append("files", file);
      const query = target ? "?" + new URLSearchParams({ target: target.id }) : "";
      const response = await fetch(path + "/inspect" + query, { method: "POST", credentials: "same-origin", body: data });
      if (!response.ok) {
        const body = await response.json().catch(() => null) as { error?: string; message?: string } | null;
        throw new Error(body?.error ?? body?.message ?? "上传检查失败（" + response.status + "）");
      }
      return await response.json() as SkillInspection;
    },
    onSuccess: (record) => {
      setSelection(record.packages.filter(({ unchanged }) => !unchanged).map(({ id }) => id));
      setPreview(record);
    },
  });
  const save = useMutation({
    mutationFn: ({ uploadId, ids }: { uploadId: string; ids: string[] }) =>
      api<{ results: SkillImportResult[] }>(path + "/import", "POST", { uploadId, selections: ids.map((id) => ({ id })) }),
    onSuccess: async ({ results }) => { setResults(results); await onImported(results); },
  });
  const busy = inspect.isPending || save.isPending;
  function choose(list: FileList | null) {
    const files = Array.from(list ?? []);
    if (!files.length) return;
    setCandidate({ name: files[0]!.webkitRelativePath.split("/")[0] || files[0]!.name, files });
    setPreview(undefined);
    setResults(undefined);
    inspect.reset();
    save.reset();
  }
  const failures = preview?.failures ?? [];
  const byId = new Map(preview?.packages.map((item) => [item.id, item]));
  const error = inspect.error ?? save.error;
  return <Modal open destroyOnHidden title={target ? "上传覆盖 · " + target.name : "上传 Skill"}
    width={660} onCancel={() => { if (!busy) onClose(); }} footer={[
      <Button key="close" disabled={busy} onClick={onClose}>{results ? "完成" : "取消"}</Button>,
      ...(!results && preview && selection.length ? [
        <Button key="import" type="primary" loading={save.isPending} onClick={() => save.mutate({ uploadId: preview.uploadId, ids: selection })}>
          导入为草稿（{selection.length}）
        </Button>,
      ] : !preview && candidate ? [
        <Button key="inspect" type="primary" loading={inspect.isPending} onClick={() => inspect.mutate(candidate.files)}>上传并检查</Button>,
      ] : []),
    ]}>
    <Space orientation="vertical" style={{ width: "100%" }} size={16}>
      <input hidden type="file" ref={(node) => { directory.current = node; node?.setAttribute("webkitdirectory", ""); }}
        onChange={(event) => { choose(event.target.files); event.target.value = ""; }}/>
      <input hidden type="file" ref={archive} accept=".zip,application/zip"
        onChange={(event) => { choose(event.target.files); event.target.value = ""; }}/>
      <Space wrap>
        <Button disabled={busy} onClick={() => directory.current?.click()}>选择文件夹</Button>
        <Button disabled={busy} onClick={() => archive.current?.click()}>选择 ZIP</Button>
      </Space>
      {candidate && <Typography.Text className="skill-break">{candidate.name} · {candidate.files.length} 个上传文件 · {byteSize(candidate.files.reduce((sum, file) => sum + file.size, 0))}</Typography.Text>}
      {!preview && <Typography.Text type="secondary">
        可上传单个 Skill 或包含多个 Skill 的父目录。每包须包含根文件 SKILL.md。每次最多 50 个 Skill、200 MiB，每包最多 1,000 个文件、50 MiB，单文件最多 20 MiB。ZIP 按解压大小计算。
      </Typography.Text>}
      {error && <Alert type="error" showIcon title={error.message}/>}
      {!!failures.length && <Alert type="error" showIcon title="部分内容未通过检查" description={<ul className="skill-result-list">
        {failures.map(({ name, error }, index) => <li key={name + index}><strong>{name}</strong> · {error}</li>)}
      </ul>}/>}
      {results && <ul className="skill-result-list">{results.map((result) => <li key={result.id}>
        <Tag color={result.status === "failed" ? "error" : result.status === "unchanged" ? "default" : "success"}>{resultsText[result.status]}</Tag>
        <strong>{byId.get(result.id)?.name}</strong>{result.status === "failed" && " · " + result.error}
      </li>)}</ul>}
      {preview && !results && (preview.packages.length ? <>
        {preview.packages.some(({ existing, unchanged }) => existing && !unchanged) &&
          <Alert type="warning" showIcon title="覆盖会替换整个草稿包" description="删除项将在新草稿中移除。已发布版本仍可在版本历史查看。"/>}
        <div className="skill-upload-packages">{preview.packages.map(({ id, name, manifest, existing, diff, unchanged }) =>
          <section key={id} className="skill-upload-package">
            <Space wrap size={8}>
              <Checkbox disabled={unchanged || busy} checked={selection.includes(id)} onChange={(event) =>
                setSelection((value) => event.target.checked ? [...value, id] : value.filter((chosen) => chosen !== id))}>{name}</Checkbox>
              <Tag color={unchanged ? "default" : existing ? "warning" : "success"}>{unchanged ? "内容相同" : existing ? "覆盖草稿" : "新建草稿"}</Tag>
              <Typography.Text type="secondary">{manifest.files.length} 个文件 · {byteSize(manifest.totalBytes)}</Typography.Text>
            </Space>
            {!unchanged && <Collapse ghost items={[{ key: "diff",
              label: `新增 ${diff.added.length} · 修改 ${diff.changed.length} · 删除 ${diff.removed.length}`, children: <Diff diff={diff}/> }]}
              defaultActiveKey={preview.packages.length === 1 ? ["diff"] : []}/>}
          </section>)}</div>
      </> : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="没有可导入的 Skill"/>)}
    </Space>
  </Modal>;
}
