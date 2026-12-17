import { FailureText } from "@mothership/ui";
import { currentLanguage, translate, useT } from "@mothership/ui/i18n";
import { Alert, Button, Empty, Spin, Tag, Typography } from "antd";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import type { BrowserApi } from "@mothership/ui";
import type { PluginFile } from "../contracts";
import { pluginFileChanges, readPluginFileDiff, type PluginFileChange, type PluginFileSource } from "./file-diff";
import { pluginAdminApi, pluginPath, type PluginFileTarget } from "./resource";

/** Formats the bytes reported by the immutable manifest. */
export function formatPluginBytes(size: number) {
  if (size < 1024) return `${size} B`;
  const unit = size >= 1024 ** 2 ? "MiB" : "KiB";
  return `${(size / (unit === "MiB" ? 1024 ** 2 : 1024)).toLocaleString(currentLanguage(), { maximumFractionDigits: 1 })} ${unit}`;
}

const changeLabel = {
  added: { get label() { return translate("common.added"); }, color: "success" },
  changed: { get label() { return translate("common.edit2"); }, color: "warning" },
  removed: { get label() { return translate("common.delete"); }, color: "error" },
};
const diffSigns = { added: "＋", removed: "−", context: " " };

/** Shares one selectable file card between frozen package browsing and version comparison. */
function FileOption({ path, selected, change, onSelect }: {
  path: string; selected: boolean; change?: PluginFileChange["kind"]; onSelect: () => void;
}) {
  const separator = path.lastIndexOf("/");
  const filename = path.slice(separator + 1);
  const directory = separator < 0 ? "" : path.slice(0, separator);
  return <Button type="text" block className="plugin-file-option" aria-pressed={selected}
    aria-label={`${change ? changeLabel[change].label + " " : ""}${path}`} title={path} onClick={onSelect}>
    <span className="plugin-file-option-copy">
      <span className="plugin-file-option-top">
        {change && <Tag color={changeLabel[change].color}>{changeLabel[change].label}</Tag>}
        <span className="plugin-file-name">{filename}</span>
      </span>
      {directory && <span className="plugin-file-directory">{directory}/</span>}
    </span>
  </Button>;
}

/** Keeps the full immutable path and metadata readable while actions stay aligned independently. */
function FileHeading({ path, description, action }: { path: string; description: string; action?: ReactNode }) {
  return <div className="plugin-file-heading">
    <div className="plugin-file-heading-copy">
      <Typography.Text strong className="plugin-file-title">{path}</Typography.Text>
      <Typography.Text type="secondary" className="plugin-file-meta">{description}</Typography.Text>
    </div>
    {action}
  </div>;
}

function FileDiffContent({ api, change }: { api: BrowserApi; change: PluginFileChange }) {
  const t = useT();
  const result = useQuery({
    queryKey: [pluginPath, "file-diff", change.path, change.before?.target, change.after?.target],
    queryFn: ({ signal }) => readPluginFileDiff(api, change, signal),
  });
  if (result.isPending) return <Spin aria-label={t("plugins.loadTextComparison")}/>;
  if (result.isError) return <Alert type="error" showIcon title={t("plugins.couldNotLoadTextComparison")} description={<FailureText failure={result.error}/>}
    action={<Button loading={result.isFetching} onClick={() => void result.refetch()}>{t("common.retry")}</Button>}/>;
  if (result.data.status === "limit") return <Alert type="info" showIcon title={t("plugins.textComparisonLimitExceeded")}
    description={t("plugins.reviewChangesInTheFileList")}/>;
  if (result.data.status === "unavailable") return <Alert type="info" showIcon title={t("plugins.noTextComparison")}
    description={t("plugins.textPreviewUnavailableOnOneOr")}/>;
  if (!result.data.lines.length) return <Typography.Text type="secondary">{t("plugins.fileContainsNoText")}</Typography.Text>;
  return <pre className="plugin-source plugin-diff-source" tabIndex={0} aria-label={t("plugins.textComparison", { path: change.path })}>
    {result.data.lines.map(({ kind, text }, index) =>
      <span className={`plugin-diff-line plugin-diff-${kind}`} key={index}>{diffSigns[kind]} {text}{"\n"}</span>)}
  </pre>;
}

/** Shows manifest changes and reads before/after source only for the selected path. */
export function PluginFileDiff({ api, previous, next }: { api: BrowserApi; previous?: PluginFileSource; next: PluginFileSource }) {
  const t = useT();
  const [path, setPath] = useState<string>();
  const changes = pluginFileChanges(previous, next);
  const selected = changes.find(change => change.path === path) ?? changes[0];
  if (!changes.length) return <Empty description={t("plugins.identicalContent")}/>;
  return <div className="plugin-files">
    <div className="plugin-file-list" role="group" aria-label={t("plugins.fileChanges")}>
      {changes.map(change => <FileOption key={change.path} path={change.path} change={change.kind}
        selected={selected?.path === change.path} onSelect={() => setPath(change.path)}/>)}
    </div>
    <div className="plugin-file-content">
      {selected ? <><FileHeading path={selected.path}
        description={t("plugins.readOnlyComparison", { label: changeLabel[selected.kind].label, value: formatPluginBytes((selected.after ?? selected.before)!.file.size) })}/>
        <FileDiffContent key={selected.path} api={api} change={selected}/></>
        : <Typography.Text type="secondary">{t("plugins.selectAFileToCompareText")}</Typography.Text>}
    </div>
  </div>;
}

function FileContent({ api, target, file, packageVersion }: { api: BrowserApi; target: PluginFileTarget; file: PluginFile; packageVersion?: string }) {
  const t = useT();
  const { path } = file;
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
  return <div className="plugin-file-content">
    <FileHeading path={path} description={t("plugins.frozenFile", { value: packageVersion ? "v" + packageVersion + " · " : "", value2: formatPluginBytes(file.size) })}
      action={<Button loading={download.isPending} onClick={() => download.mutate()}>{t("plugins.downloadFile")}</Button>}/>
    {download.error && <Alert type="error" showIcon title={t("plugins.downloadFailed")} description={<FailureText failure={download.error}/>}/>}
    {preview.isPending ? <Spin aria-label={t("plugins.loadFilePreview")}/> : preview.isError ? <Alert type="error" showIcon title={t("plugins.couldNotReadFile")} description={<FailureText failure={preview.error}/>}
      action={<Button loading={preview.isFetching} onClick={() => void preview.refetch()}>{t("common.retry")}</Button>}/> : preview.data.text === null ? <Alert type="info" showIcon title={t("plugins.textPreviewUnavailable")} description={t("plugins.downloadTheOriginalForOfflineReview")}/>
      : <pre className="plugin-source" tabIndex={0} aria-label={t("plugins.source", { path })}>{preview.data.text}</pre>}
  </div>;
}

/** Loads only the selected manifest path and presents untrusted Markdown and source as plain text. */
export function PluginFiles({ api, files, target, path, packageVersion, onSelect }: {
  api: BrowserApi; target: PluginFileTarget; files: PluginFile[]; path?: string; packageVersion?: string; onSelect: (path: string) => void;
}) {
  const t = useT();
  if (!files.length) return <Empty description={t("plugins.emptyPackage")}/>;
  const selected = files.find(file => file.path === path) ?? files[0]!;
  return <div className="plugin-files">
    <div className="plugin-file-list" role="group" aria-label={t("plugins.packageFileList")}>
      {files.map(file => <FileOption key={file.path} path={file.path} selected={selected.path === file.path} onSelect={() => onSelect(file.path)}/>)}
    </div>
    <FileContent api={api} target={target} file={selected} packageVersion={packageVersion} key={selected.path}/>
  </div>;
}
