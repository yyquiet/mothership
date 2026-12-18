import { FailureText } from "@mothership/ui";
import { useLanguage, useT } from "@mothership/ui/i18n";
import { Alert, Button, Empty, Input, Segmented, Space, Spin, Tree, Typography } from "antd";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState, type Key } from "react";
import type { BrowserApi } from "@mothership/ui";
import Markdown from "react-markdown";
import { buildFileTree, byteSize, skillFileUrl, type DisplayFile } from "./files";

const image = /\.(?:png|jpe?g|gif|webp|avif|svg)$/i;
const markdown = /\.(?:md|markdown|mdx)$/i;
const text = /(?:\.(?:txt|csv|tsv|jsonl?|ya?ml|toml|xml|html?|css|scss|svg|ini|cfg|conf|env|log|diff|patch|sql|[cm]?[jt]sx?|vue|svelte|sh|bash|zsh|fish|ps1|bat|cmd|pyw?|rb|php|lua|pl|pm|go|rs|java|kt|kts|swift|cs|[ch](?:pp|xx)?|r|tex|rst|adoc|ipynb)|(?:^|\/)(?:README|LICENSE|NOTICE|COPYING|Dockerfile|Makefile))$/i;
const previewLimit = 2 * 1024 * 1024;

const readBytes = (api: BrowserApi, url: string, signal?: AbortSignal) => api.raw(url, { signal });

/** Downloads through the account-bound transport and keeps authorization failures in the open viewer. */
export function SkillDownload({ api, url, filename, small, children }: {
  api: BrowserApi; url: string; filename: string; draft: boolean; small?: boolean; children: string;
}) {
  const download = useMutation({ mutationFn: async () => {
    const blob = await (await readBytes(api, url)).blob();
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob); link.download = filename; link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  } });
  return <><Button size={small ? "small" : "middle"} loading={download.isPending} onClick={() => download.mutate()}>{children}</Button>
    {download.error && <Alert type="error" showIcon title={<FailureText failure={download.error}/>}/>}</>;
}

function PackageImage({ api, url, alt, draft }: { api: BrowserApi; url: string; alt: string; draft: boolean }) {
  const t = useT();
  const [failed, setFailed] = useState(false);
  const [source, setSource] = useState<string>();
  const image = useQuery({ queryKey: ["skill-image", url], retry: false, queryFn: async ({ signal }) => (await readBytes(api, url, signal)).blob() });
  useEffect(() => {
    if (!image.data) { setSource(undefined); return; }
    const value = URL.createObjectURL(image.data); setSource(value); setFailed(false);
    return () => URL.revokeObjectURL(value);
  }, [image.data]);
  return image.error ? <Alert type="error" showIcon title={<FailureText failure={image.error}/>}/>
    : failed ? <Typography.Text type="warning" role="alert">{draft ? t("skills.couldNotReadImageRefreshThe") : t("skills.cannotDisplayImageDownloadToView")}</Typography.Text>
    : source ? <img src={source} alt={alt} loading="lazy" onError={() => setFailed(true)}/> : <Typography.Text type="secondary">{t("skills.loadingImage")}</Typography.Text>;
}

function relativeImage(source: string | undefined, selected: string, files: DisplayFile[]) {
  if (!source || source.startsWith("/") || /^[a-z][a-z0-9+.-]*:/i.test(source)) return;
  const parts = selected.split("/").slice(0, -1);
  let path: string;
  try { path = decodeURIComponent(source.split(/[?#]/)[0]!); }
  catch { return; }
  for (const part of path.split("/")) {
    if (part === "..") { if (!parts.length) return; parts.pop(); }
    else if (part && part !== ".") parts.push(part);
  }
  const target = parts.join("/");
  return image.test(target) && files.some((item) => item.path === target && item.size <= previewLimit) ? target : undefined;
}

function FilePreview({ api, file, base, files, revision }: { api: BrowserApi; file: DisplayFile; base: string; files: DisplayFile[]; revision?: number }) {
  const t = useT();
  const [mode, setMode] = useState<"render" | "source">("render");
  const renderImage = image.test(file.path);
  const renderMarkdown = markdown.test(file.path);
  const renderText = renderMarkdown || text.test(file.path) || /^scripts\/.+/i.test(file.path);
  const previewable = file.size <= previewLimit;
  const needsText = renderText && !renderImage && previewable;
  const kind = renderImage ? t("skills.image") : renderMarkdown ? "Markdown" : renderText ? t("skills.textSource") : t("skills.binary");
  const url = skillFileUrl(base, file.path, revision);
  const content = useQuery({
    queryKey: ["skill-file", url], enabled: needsText, retry: false,
    queryFn: async ({ signal }) => {
      const response = await readBytes(api, url, signal);
      try {
        const source = new TextDecoder("utf-8", { fatal: true }).decode(await response.arrayBuffer());
        return source.includes("\0") ? null : source;
      } catch (error) {
        if (error instanceof TypeError) return null;
        throw error;
      }
    },
  });
  const contents = content.data;
  const rendered = file.path === "SKILL.md" ? contents?.replace(/^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, "") : contents;
  return <section className="skill-preview" aria-label={t("skills.filePreview")}>
    <div className="skill-preview-header"><div className="skill-file-meta">
      <Typography.Text strong className="skill-file-path">{file.path}</Typography.Text>
      <Typography.Text type="secondary">{kind} · {byteSize(file.size)} {t("skills.readOnly")}</Typography.Text>
    </div><SkillDownload api={api} small url={url} filename={file.path.split("/").at(-1)!} draft={revision !== undefined}>{t("skills.downloadOriginal")}</SkillDownload></div>
    {renderImage && previewable ?
      <><PackageImage api={api} url={skillFileUrl(base, file.path, revision, "image")} draft={revision !== undefined} alt={file.path.split("/").at(-1)!}/>
        <Typography.Text type="secondary">{t("skills.imageOnlyEmbeddedScriptsAreDisabled")}</Typography.Text></>
      : needsText && content.isPending ? <Spin description={t("skills.readingFile")} spinning><div className="skill-preview-loading"/></Spin>
      : content.error ? <Alert type="error" showIcon title={<FailureText failure={content.error}/>}/>
      : contents !== undefined && contents !== null ?
        <>{renderMarkdown && <Segmented aria-label={t("skills.markdownView")} value={mode} onChange={setMode}
          options={[{ value: "render", label: t("skills.rendered") }, { value: "source", label: t("skills.source") }]}/>}
          {renderMarkdown && mode === "render" ? <div className="skill-markdown"><Markdown skipHtml components={{
            img({ src, alt }) {
              const local = relativeImage(typeof src === "string" ? src : undefined, file.path, files);
              return local ? <PackageImage api={api} url={skillFileUrl(base, local, revision, "image")} draft={revision !== undefined} alt={alt ?? ""}/> : alt;
            },
            a({ href, children }) {
              return href && /^https?:\/\//i.test(href) ? <a href={href} target="_blank" rel="noreferrer noopener">{children}</a> : <>{children}</>;
            },
          }}>{rendered}</Markdown></div> : <pre className="skill-source">{contents}</pre>}
        </> : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={!previewable
          ? t("skills.fileExceeds2MibDownloadTo") : t("skills.previewUnavailableDownloadToView")}/>}
  </section>;
}

/** Shows a navigable hierarchy and safe read-only preview of one immutable version. */
export function SkillFilesView({ api, name, files, base, revision }: { api: BrowserApi; name: string; files: DisplayFile[]; base: string; revision?: number }) {
  const t = useT();
  const { code } = useLanguage();
  const [query, setQuery] = useState("");
  const tree = useMemo(() => buildFileTree(name, files, query, code), [name, files, query, code]);
  const [expanded, setExpanded] = useState<Key[]>(tree.directories);
  const [searchExpanded, setSearchExpanded] = useState<Key[]>();
  const [selected, setSelected] = useState("SKILL.md");
  const matching = query.trim().length > 0;
  const sizes = useMemo(() => new Map(files.map(({ path, size }) => [path, size])), [files]);
  const file = files.find(({ path }) => path === selected) ?? files[0];
  return <div className="skill-file-layout">
    <Space orientation="vertical" size={10} className="skill-directory">
      <Typography.Text strong>{t("skills.file")} {files.length}</Typography.Text>
      <Input aria-label={t("skills.searchSkillFiles")} placeholder={t("skills.searchFilePaths")} value={query} allowClear onChange={(event) => {
        setQuery(event.target.value);
        setSearchExpanded(undefined);
      }}/>
      {tree.hasFiles ? <Tree.DirectoryTree aria-label={t("skills.skillDirectory")} treeData={[tree.root]} expandedKeys={matching ? searchExpanded ?? tree.directories : expanded}
        autoExpandParent={false} selectedKeys={file ? [file.path] : []} onExpand={matching ? setSearchExpanded : setExpanded}
        titleRender={(node) => <span className="skill-tree-row">
          <span className="skill-tree-name" title={String(node.key || node.title)}>{node.title}</span>
          {node.isLeaf && <small>{byteSize(sizes.get(String(node.key)) ?? 0)}</small>}
        </span>}
        onSelect={(_keys, info) => { if (info.node.isLeaf) setSelected(String(info.node.key)); }} blockNode height={336}/>
        : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t("skills.noMatchingFiles")}/>}
    </Space>
    {file ? <FilePreview api={api} key={file.path} file={file} base={base} files={files} revision={revision}/> : <Empty description={t("skills.noFiles")}/>}
  </div>;
}
