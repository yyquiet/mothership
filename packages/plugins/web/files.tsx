import { Alert, Button, Empty, Space, Spin, Tag, Typography } from "antd";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { BrowserApi } from "@mothership/ui";
import type { PluginFile } from "../contracts";
import { pluginFileChanges, readPluginFileDiff, type PluginFileChange, type PluginFileSource } from "./file-diff";
import { pluginAdminApi, pluginPath, type PluginFileTarget } from "./resource";

/** Formats the bytes reported by the immutable manifest. */
export function formatPluginBytes(size: number) {
  if (size < 1024) return `${size} B`;
  const unit = size >= 1024 ** 2 ? "MiB" : "KiB";
  return `${(size / (unit === "MiB" ? 1024 ** 2 : 1024)).toLocaleString("zh-CN", { maximumFractionDigits: 1 })} ${unit}`;
}

const changeLabel = {
  added: { label: "新增", color: "success" },
  changed: { label: "修改", color: "warning" },
  removed: { label: "删除", color: "error" },
};
const diffSigns = { added: "＋", removed: "−", context: " " };

function FileDiffContent({ api, change }: { api: BrowserApi; change: PluginFileChange }) {
  const result = useQuery({
    queryKey: [pluginPath, "file-diff", change.path, change.before?.target, change.after?.target],
    queryFn: ({ signal }) => readPluginFileDiff(api, change, signal),
  });
  if (result.isPending) return <Spin aria-label="加载文本对照"/>;
  if (result.isError) return <Alert type="error" showIcon title="文本对照读取失败" description={result.error.message}
    action={<Button loading={result.isFetching} onClick={() => void result.refetch()}>重试</Button>}/>;
  if (result.data.status === "limit") return <Alert type="info" showIcon title="超出文本对照上限"
    description="可按文件清单核对变化，并在包内文件或发布版本详情中查看制品。"/>;
  if (result.data.status === "unavailable") return <Alert type="info" showIcon title="此文件没有文本对照"
    description="至少一侧没有可用的文本预览。文件清单仍显示变化。"/>;
  if (!result.data.lines.length) return <Typography.Text type="secondary">文件没有文本内容。</Typography.Text>;
  return <pre className="plugin-source plugin-diff-source" tabIndex={0} aria-label={`${change.path} 文本对照`}>
    {result.data.lines.map(({ kind, text }, index) =>
      <span className={`plugin-diff-line plugin-diff-${kind}`} key={index}>{diffSigns[kind]} {text}{"\n"}</span>)}
  </pre>;
}

/** Shows manifest changes and reads before/after source only for the selected path. */
export function PluginFileDiff({ api, previous, next }: { api: BrowserApi; previous?: PluginFileSource; next: PluginFileSource }) {
  const [path, setPath] = useState<string>();
  const changes = pluginFileChanges(previous, next);
  const selected = changes.find(change => change.path === path);
  if (!changes.length) return <Empty description="文件内容无差异"/>;
  return <div className="plugin-files">
    <div className="plugin-file-list" role="group" aria-label="文件差异清单">
      {changes.map(change => <div className="plugin-file-change" key={change.path}>
        <Tag color={changeLabel[change.kind].color}>{changeLabel[change.kind].label}</Tag>
        <Button type="link" aria-pressed={selected?.path === change.path} onClick={() => setPath(change.path)}>{change.path}</Button>
      </div>)}
    </div>
    <div className="plugin-file-content">
      {selected ? <><Typography.Text strong className="plugin-break">{selected.path}</Typography.Text>
        <FileDiffContent key={selected.path} api={api} change={selected}/></>
        : <Typography.Text type="secondary">选择文件查看文本对照。</Typography.Text>}
    </div>
  </div>;
}

function FileContent({ api, target, path }: { api: BrowserApi; target: PluginFileTarget; path: string }) {
  const client = pluginAdminApi(api);
  const preview = useQuery({ queryKey: [pluginPath, "file", target, path], queryFn: ({ signal }) => client.file(target, path, signal) });
  const download = useMutation({ mutationFn: async () => {
    const response = await client.download(target, path);
    const blob = new Blob([await response.arrayBuffer()], { type: "application/octet-stream" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = path.split("/").at(-1) ?? "plugin-file";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  } });
  if (preview.isPending) return <Spin aria-label="加载文件预览"/>;
  if (preview.isError) return <Alert type="error" showIcon title="文件读取失败" description={preview.error.message}
    action={<Button loading={preview.isFetching} onClick={() => void preview.refetch()}>重试</Button>}/>;
  return <div className="plugin-file-content">
    <div className="ms-toolbar">
      <Typography.Text strong className="plugin-break">{path}</Typography.Text>
      <Typography.Text type="secondary">{formatPluginBytes(preview.data.size)}</Typography.Text>
      <Button size="small" loading={download.isPending} onClick={() => download.mutate()}>下载文件</Button>
    </div>
    {download.error && <Alert type="error" showIcon title="下载失败" description={download.error.message}/>}
    {preview.data.text === null ? <Alert type="info" showIcon title="此文件没有文本预览" description="可以下载原始文件进行离线审阅。"/>
      : <pre className="plugin-source" tabIndex={0} aria-label={`${path} 源码`}>{preview.data.text}</pre>}
  </div>;
}

/** Loads only the selected manifest path and presents untrusted Markdown and source as plain text. */
export function PluginFiles({ api, files, target, path, onSelect }: {
  api: BrowserApi; target: PluginFileTarget; files: PluginFile[]; path?: string; onSelect: (path: string) => void;
}) {
  if (!files.length) return <Empty description="包内没有文件"/>;
  const selected = files.find(file => file.path === path) ?? files[0]!;
  return <div className="plugin-files">
    <Space orientation="vertical" size={4} className="plugin-file-list" role="group" aria-label="包内文件列表">
      {files.map(file => <Button key={file.path} block type={selected.path === file.path ? "default" : "text"}
        aria-pressed={selected.path === file.path} onClick={() => onSelect(file.path)}>{file.path}</Button>)}
    </Space>
    <FileContent api={api} target={target} path={selected.path} key={selected.path}/>
  </div>;
}
