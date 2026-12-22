import { FailureText } from "@mothership/ui";
import { useT } from "@mothership/ui/i18n";
import { Alert, Button, Empty, Input, Space, Typography } from "antd";
import { useMutation } from "@tanstack/react-query";
import type { BrowserApi } from "@mothership/ui";
import type { KnowledgeSearchResult } from "../contracts";
import { knowledgePath } from "./view";

/** Tests the verified semantic path without generating an answer or linking anonymous source URLs. */
export function KnowledgeSearch({ api, resourceId, query, onQuery, disabledReason, onOpen }: {
  api: BrowserApi; resourceId: string; query: string; onQuery: (query: string) => void; disabledReason?: string; onOpen: (id: string, referenceId?: string) => void;
}) {
  const t = useT();
  const search = useMutation({ mutationFn: (value: string) => api<KnowledgeSearchResult>(`${knowledgePath}/${resourceId}/search`, "POST", { query: value.trim() }) });
  return <Space orientation="vertical" size={16} className="ms-full-width">
    <Typography.Paragraph type="secondary">{t("knowledge.searchReadyDocumentsForExcerptsAnd")}</Typography.Paragraph>
    {disabledReason && <Alert type="warning" showIcon title={disabledReason}/>}
    <label htmlFor="knowledge-search-query"><Typography.Text strong>{t("knowledge.searchQuery")}</Typography.Text></label>
    <Input.TextArea id="knowledge-search-query" rows={3} value={query} placeholder={t("knowledge.askAQuestionAboutYourDocuments")}
      onChange={event => { onQuery(event.target.value); search.reset(); }} disabled={search.isPending}/>
    <div className="knowledge-right"><Button type="primary" disabled={!!disabledReason || !query.trim()} loading={search.isPending}
      onClick={() => search.mutate(query)}>{t("knowledge.semanticSearch")}</Button></div>
    {search.error && <Alert type="error" showIcon title={<FailureText failure={search.error}/>} description={t("knowledge.queryKeptRetryLater")}/>}
    {!search.isPending && !search.error && search.data && <div aria-live="polite">
      {search.data.results.length ? search.data.results.map(hit => <article className="knowledge-hit" key={hit.id}>
        <div className="knowledge-section-heading"><Typography.Text strong className="knowledge-break">{hit.title}</Typography.Text>
          <Button type="link" onClick={() => onOpen(hit.documentId, hit.id)}>{t("knowledge.viewSource")}</Button></div>
        <Typography.Paragraph type="secondary">{[hit.position, hit.score === undefined ? undefined : t("knowledge.relevance", { value: hit.score.toFixed(3) })].filter(Boolean).join(" · ")}</Typography.Paragraph>
        <p className="knowledge-excerpt">{hit.content}</p>
      </article>) : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t("knowledge.noRelevantDocumentsTryRephrasingOr")}/>}
    </div>}
    {!search.data && !search.error && <Typography.Text type="secondary">{t("knowledge.matchesAndSourcesAppearHere")}</Typography.Text>}
  </Space>;
}
