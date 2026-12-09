import { Descriptions, Empty, Space, Tag, Typography } from "antd";
import type { PluginSourceCode } from "../contracts";
import { pluginSourceNotices, sourceDirectoryLabel, sourceRepository } from "../source-code";

/** Displays private observations frozen with this version, without treating them as verified build provenance. */
export function PluginSourceCodeView({ sources = [] }: { sources?: PluginSourceCode[] }) {
  return <section className="plugin-source-code" aria-label="源码来源">
    <Typography.Paragraph type="secondary">投稿时记录，仅作者与平台管理员可见。Git 状态仅供维护参考，不影响分发审核；不查询远端当前状态。</Typography.Paragraph>
    {!sources.length && <Empty description="本次投稿未记录源码信息"/>}
    {sources.map(source => {
      const repository = sourceRepository(source.repository), notices = pluginSourceNotices(source);
      return <article key={source.projectId} className="plugin-source-code-card">
        <Space wrap className="plugin-source-code-heading"><Typography.Text strong code>{source.packageName}</Typography.Text>
          {notices.map(notice => <Tag key={notice.state} color={notice.kind}>{notice.label}</Tag>)}</Space>
        <Descriptions column={1} size="small" colon={false}
          classNames={{ label: "plugin-source-code-label", content: "plugin-source-code-value" }} items={[
          { key: "repository", label: "源码仓库", children: repository ? /^https?:/.test(repository)
            ? <Typography.Link href={repository} target="_blank" rel="noreferrer">{repository} ↗</Typography.Link> : <Typography.Text code>{repository}</Typography.Text> : "未识别" },
          { key: "directory", label: "项目目录", children: sourceDirectoryLabel(source.directory) },
          { key: "commit", label: "当前提交", children: source.commit ? <Typography.Text code copyable>{source.commit}</Typography.Text> : "未记录" },
          { key: "branch", label: "分支 / 远端", children: [source.branch, source.remote].filter(Boolean).join(" · ") || "未识别" },
          { key: "checked", label: "检查时间", children: <time dateTime={source.checkedAt}>
            {new Date(source.checkedAt).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false })}
          </time> },
        ]}/>
        {notices.filter(notice => notice.kind !== "success").map(notice => <Typography.Paragraph key={notice.state} type="secondary" className="plugin-source-code-note">{notice.detail}</Typography.Paragraph>)}
      </article>;
    })}
    <Typography.Text type="secondary">源码来处不替代发布包检查，也不证明源码与构建产物完全一致。</Typography.Text>
  </section>;
}
