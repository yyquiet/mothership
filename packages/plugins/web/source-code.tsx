import { currentLanguage, useT } from "@mothership/ui/i18n";
import { Descriptions, Empty, Space, Tag, Typography } from "antd";
import type { PluginSourceCode } from "../contracts";
import { pluginSourceNotices, sourceRepository } from "../source-code";

/** Displays private observations frozen with this version, without treating them as verified build provenance. */
export function PluginSourceCodeView({ sources = [] }: { sources?: PluginSourceCode[] }) {
  const t = useT();
  return <section className="plugin-source-code" aria-label={t("plugins.sourceProvenance")}>
    <Typography.Paragraph type="secondary">{t("plugins.recordedAtSubmissionForAuthorsAnd")}</Typography.Paragraph>
    {!sources.length && <Empty description={t("plugins.noSourceInformationRecorded")}/>}
    {sources.map(source => {
      const repository = sourceRepository(source.repository), notices = pluginSourceNotices(source);
      return <article key={source.projectId} className="plugin-source-code-card">
        <Space wrap className="plugin-source-code-heading"><Typography.Text strong code>{source.packageName}</Typography.Text>
          {notices.map(notice => <Tag key={notice.state} color={notice.kind}>{t(`plugins.git-${notice.state}Label`)}</Tag>)}</Space>
        <Descriptions column={1} size="small" colon={false}
          classNames={{ label: "plugin-source-code-label", content: "plugin-source-code-value" }} items={[
          { key: "repository", label: t("plugins.sourceRepository"), children: repository ? /^https?:/.test(repository)
            ? <Typography.Link href={repository} target="_blank" rel="noreferrer">{repository} ↗</Typography.Link> : <Typography.Text code>{repository}</Typography.Text> : t("plugins.unrecognized") },
          { key: "directory", label: t("plugins.projectDirectory"), children: source.directory === "." ? t("plugins.repositoryRoot") : source.directory || t("plugins.unrecognized") },
          { key: "commit", label: t("plugins.currentCommit"), children: source.commit ? <Typography.Text code copyable>{source.commit}</Typography.Text> : t("plugins.notRecorded") },
          { key: "branch", label: t("plugins.branchRemote"), children: [source.branch, source.remote].filter(Boolean).join(" · ") || t("plugins.unrecognized") },
          { key: "checked", label: t("plugins.checked"), children: <time dateTime={source.checkedAt}>
            {new Date(source.checkedAt).toLocaleString(currentLanguage(), { timeZone: "Asia/Shanghai", hour12: false })}
          </time> },
        ]}/>
        {notices.filter(notice => notice.kind !== "success").map(notice => <Typography.Paragraph key={notice.state} type="secondary" className="plugin-source-code-note">{t(`plugins.git-${notice.state}Detail`)}</Typography.Paragraph>)}
      </article>;
    })}
    <Typography.Text type="secondary">{t("plugins.verifyThePackageSeparatelyProvenanceAlone")}</Typography.Text>
  </section>;
}
