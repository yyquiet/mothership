import { Alert, Button, Empty, Input, Segmented, Space, Spin, Tree, Typography } from "antd";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState, type Key } from "react";
import Markdown from "react-markdown";
import { buildFileTree, byteSize, type DisplayFile } from "./files";

const image = /\.(?:png|jpe?g|gif|webp|avif|svg)$/i;
const markdown = /\.(?:md|markdown|mdx)$/i;
const text = /(?:\.(?:txt|csv|tsv|jsonl?|ya?ml|toml|xml|html?|css|scss|svg|ini|cfg|conf|env|log|diff|patch|sql|[cm]?[jt]sx?|vue|svelte|sh|bash|zsh|fish|ps1|bat|cmd|pyw?|rb|php|lua|pl|pm|go|rs|java|kt|kts|swift|cs|[ch](?:pp|xx)?|r|tex|rst|adoc|ipynb)|(?:^|\/)(?:README|LICENSE|NOTICE|COPYING|Dockerfile|Makefile))$/i;
const previewLimit = 2 * 1024 * 1024;

export function skillFileUrl(base: string, path: string, preview?: "image") {
  return base + "/file?" + new URLSearchParams({ path, ...(preview ? { preview } : {}) });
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

function FilePreview({ file, base, files, revision }: { file: DisplayFile; base: string; files: DisplayFile[]; revision?: number }) {
  const [mode, setMode] = useState<"render" | "source">("render");
  const [imageError, setImageError] = useState(false);
  const renderImage = image.test(file.path);
  const renderMarkdown = markdown.test(file.path);
  const renderText = renderMarkdown || text.test(file.path) || /^scripts\/.+/i.test(file.path);
  const previewable = file.size <= previewLimit;
  const needsText = renderText && !renderImage && previewable;
  const kind = renderImage ? "图片" : renderMarkdown ? "Markdown" : renderText ? "文本 / 源码" : "二进制文件";
  const url = skillFileUrl(base, file.path);
  const content = useQuery({
    queryKey: ["skill-file", url, revision], enabled: needsText,
    queryFn: async ({ signal }) => {
      const response = await fetch(url, { signal, credentials: "same-origin" });
      if (!response.ok) throw new Error("读取文件失败（" + response.status + "）");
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
  return <section className="skill-preview" aria-label="文件预览">
    <div className="skill-preview-header"><div className="skill-file-meta">
      <Typography.Text strong className="skill-file-path">{file.path}</Typography.Text>
      <Typography.Text type="secondary">{kind} · {byteSize(file.size)} · 只读</Typography.Text>
    </div><Button size="small" href={url}>下载原文件</Button></div>
    {renderImage && previewable ? imageError ? <Alert type="warning" title="无法显示此图片，可下载查看。"/> :
      <><img src={skillFileUrl(base, file.path, "image")} onError={() => setImageError(true)} alt={file.path.split("/").at(-1)!}/>
        <Typography.Text type="secondary">仅显示图片，不运行文件中的脚本。</Typography.Text></>
      : needsText && content.isPending ? <Spin description="读取文件…" spinning><div className="skill-preview-loading"/></Spin>
      : content.error ? <Alert type="error" showIcon title={content.error.message}/>
      : contents !== undefined && contents !== null ?
        <>{renderMarkdown && <Segmented aria-label="Markdown 显示方式" value={mode} onChange={setMode}
          options={[{ value: "render", label: "渲染" }, { value: "source", label: "原文" }]}/>}
          {renderMarkdown && mode === "render" ? <div className="skill-markdown"><Markdown skipHtml components={{
            img({ src, alt }) {
              const local = relativeImage(typeof src === "string" ? src : undefined, file.path, files);
              return local ? <img src={skillFileUrl(base, local, "image")} alt={alt ?? ""} loading="lazy"/> : alt;
            },
            a({ href, children }) {
              return href && /^https?:\/\//i.test(href) ? <a href={href} target="_blank" rel="noreferrer noopener">{children}</a> : <>{children}</>;
            },
          }}>{rendered}</Markdown></div> : <pre className="skill-source">{contents}</pre>}
        </> : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={!previewable
          ? "文件超过 2 MiB，请下载查看完整内容。" : "此文件不支持在线预览，请下载查看。"}/>}
  </section>;
}

/** Shows a navigable hierarchy and safe read-only preview of one immutable version. */
export function SkillFilesView({ name, files, base, revision }: { name: string; files: DisplayFile[]; base: string; revision?: number }) {
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<Key[]>(() => buildFileTree(name, files, "").directories);
  const [searchExpanded, setSearchExpanded] = useState<Key[]>();
  const [selected, setSelected] = useState("SKILL.md");
  const matching = query.trim().length > 0;
  const tree = useMemo(() => buildFileTree(name, files, query), [name, files, query]);
  const sizes = useMemo(() => new Map(files.map(({ path, size }) => [path, size])), [files]);
  const file = files.find(({ path }) => path === selected) ?? files[0];
  return <div className="skill-file-layout">
    <Space orientation="vertical" size={10} className="skill-directory">
      <Typography.Text strong>文件 · {files.length}</Typography.Text>
      <Input aria-label="搜索 Skill 文件" placeholder="搜索文件路径" value={query} allowClear onChange={(event) => {
        setQuery(event.target.value);
        setSearchExpanded(undefined);
      }}/>
      {tree.hasFiles ? <Tree.DirectoryTree aria-label="Skill 文件目录" treeData={[tree.root]} expandedKeys={matching ? searchExpanded ?? tree.directories : expanded}
        autoExpandParent={false} selectedKeys={file ? [file.path] : []} onExpand={matching ? setSearchExpanded : setExpanded}
        titleRender={(node) => <span className="skill-tree-row">
          <span className="skill-tree-name" title={String(node.key || node.title)}>{node.title}</span>
          {node.isLeaf && <small>{byteSize(sizes.get(String(node.key)) ?? 0)}</small>}
        </span>}
        onSelect={(_keys, info) => { if (info.node.isLeaf) setSelected(String(info.node.key)); }} blockNode height={336}/>
        : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="没有匹配文件"/>}
    </Space>
    {file ? <FilePreview key={file.path} file={file} base={base} files={files} revision={revision}/> : <Empty description="没有文件"/>}
  </div>;
}
