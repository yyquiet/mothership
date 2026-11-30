import { Alert, Button, Empty, Input, Space, Typography } from "antd";
import { useMutation } from "@tanstack/react-query";
import type { BrowserApi } from "@mothership/ui";
import type { KnowledgeSearchResult } from "../contracts";
import { knowledgePath } from "./view";

/** Tests the verified semantic path without generating an answer or linking anonymous source URLs. */
export function KnowledgeSearch({ api, resourceId, query, onQuery, disabledReason, onOpen }: {
  api: BrowserApi; resourceId: string; query: string; onQuery: (query: string) => void; disabledReason?: string; onOpen: (id: string, referenceId?: string) => void;
}) {
  const search = useMutation({ mutationFn: (value: string) => api<KnowledgeSearchResult>(`${knowledgePath}/${resourceId}/search`, "POST", { query: value.trim() }) });
  return <Space orientation="vertical" size={16} className="ms-full-width">
    <Typography.Paragraph type="secondary">只检索已就绪资料，显示命中片段与可验证原文，不生成回答。当前支持语义检索。</Typography.Paragraph>
    {disabledReason && <Alert type="warning" showIcon title={disabledReason}/>}
    <label htmlFor="knowledge-search-query"><Typography.Text strong>检索问题</Typography.Text></label>
    <Input.TextArea id="knowledge-search-query" rows={3} value={query} placeholder="输入想在资料中查找的问题"
      onChange={event => { onQuery(event.target.value); search.reset(); }} disabled={search.isPending}/>
    <div className="knowledge-right"><Button type="primary" disabled={!!disabledReason || !query.trim()} loading={search.isPending}
      onClick={() => search.mutate(query)}>语义检索</Button></div>
    {search.error && <Alert type="error" showIcon title={search.error.message} description="检索问题已保留，可稍后重试。"/>}
    {!search.isPending && !search.error && search.data && <div aria-live="polite">
      {search.data.results.length ? search.data.results.map(hit => <article className="knowledge-hit" key={hit.id}>
        <div className="knowledge-section-heading"><Typography.Text strong className="knowledge-break">{hit.title}</Typography.Text>
          <Button type="link" onClick={() => onOpen(hit.documentId, hit.id)}>查看原文</Button></div>
        <Typography.Paragraph type="secondary">{[hit.position, hit.score === undefined ? undefined : `相关度 ${hit.score.toFixed(3)}`].filter(Boolean).join(" · ")}</Typography.Paragraph>
        <p className="knowledge-excerpt">{hit.content}</p>
      </article>) : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="未找到相关资料。请换一种问法，或确认资料已处理就绪。"/>}
    </div>}
    {!search.data && !search.error && <Typography.Text type="secondary">命中资料和来源将在这里显示。</Typography.Text>}
  </Space>;
}
