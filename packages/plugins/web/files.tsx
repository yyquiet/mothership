import { Alert, Button, Empty, Space, Spin, Tag, Typography } from "antd";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { BrowserApi } from "@mothership/ui";
import type { PluginFile } from "../contracts";
import { pluginAdminApi, pluginPath, type PluginFileTarget } from "./resource";

/** Formats the bytes reported by the immutable manifest. */
export function formatPluginBytes(size: number) {
  if (size < 1024) return `${size} B`;
  const unit = size >= 1024 ** 2 ? "MiB" : "KiB";
  return `${(size / (unit === "MiB" ? 1024 ** 2 : 1024)).toLocaleString("zh-CN", { maximumFractionDigits: 1 })} ${unit}`;
}

/** Compares paths and SHA-256 digests from two frozen manifests without opening executable documents. */
export function PluginFileDiff({ previous, files, onOpen }: { previous: PluginFile[]; files: PluginFile[]; onOpen: (path: string) => void }) {
  const before = new Map(previous.map(file => [file.path, file.sha256]));
  const after = new Set(files.map(file => file.path));
  const changes = files.filter(file => before.get(file.path) !== file.sha256)
    .map(file => ({ path: file.path, kind: before.has(file.path) ? "changed" : "added" }));
  return <div className="plugin-file-changes">
    {changes.map(({ path, kind }) => <div className="plugin-file-change" key={path}>
      <Tag color={kind === "added" ? "success" : "warning"}>{kind === "added" ? "新增" : "修改"}</Tag>
      <Button type="link" onClick={() => onOpen(path)}>{path}</Button>
    </div>)}
    {previous.filter(file => !after.has(file.path)).map(({ path }) => <div className="plugin-file-change" key={path}>
      <Tag color="error">删除</Tag><Typography.Text code>{path}</Typography.Text>
    </div>)}
    {!changes.length && previous.every(file => after.has(file.path)) && <Empty description="文件内容无差异"/>}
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
