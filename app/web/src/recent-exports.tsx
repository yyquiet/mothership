import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Card, Empty, Pagination, Space, Spin, Typography } from "antd";
import { ApiProtocolError } from "@mothership/api/client";
import type { AppExportSummary } from "@mothership/plugins/contracts";
import { FailureText, usePermissions, WorkDrawer } from "@mothership/ui";
import { currentLanguage, useT } from "@mothership/ui/i18n";
import { ApiError, type RequestApi } from "./api";
import { retryHint, canDownload, exportStatus, exportUrl, type ExportTarget } from "./app-export";

type Props = ExportTarget & { api: RequestApi };

function formatSize(bytes: number) {
  const unit = bytes >= 1048576 ? 1048576 : bytes >= 1024 ? 1024 : 1;
  const value = new Intl.NumberFormat(currentLanguage(), { maximumFractionDigits: 2 }).format(bytes / unit);
  return value + (unit === 1048576 ? " MiB" : unit === 1024 ? " KiB" : " B");
}

function ExportList({ api, target }: { api: RequestApi; target: ExportTarget }) {
  const t = useT();
  const [now, setNow] = useState(Date.now);
  const [pending, setPending] = useState<string>();
  const [failure, setFailure] = useState<Error>();
  const transfer = useRef<AbortController | undefined>(undefined);
  const [page, setPage] = useState(1);
  const pageSize = 20;
  const path = exportUrl(target) + (page > 1 ? "&offset=" + (page - 1) * pageSize : "");
  const jobs = useQuery({
    queryKey: ["app-exports", path],
    gcTime: 0,
    retry: false,
    queryFn: ({ signal }) =>
      api<{ items: AppExportSummary[]; total: number; enabled: boolean }>(path, "GET", undefined, signal),
    refetchInterval: (query) =>
      !query.state.error &&
      query.state.data?.items.some((item) => ["building", "uploading", "verifying"].includes(item.status))
        ? 5000
        : false,
  });
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 10000);
    return () => {
      clearInterval(timer);
      transfer.current?.abort();
    };
  }, []);

  async function download(job: AppExportSummary) {
    if (transfer.current || !canDownload(job, Date.now())) return;
    const controller = (transfer.current = new AbortController());
    setPending(job.id);
    setFailure(undefined);
    try {
      const response = await api.raw(exportUrl(target, job.id), { signal: controller.signal, cache: "no-store" });
      if (response.headers.get("content-type") !== "application/gzip") throw new ApiProtocolError(response.status);
      const blob = await response.blob();
      if (controller.signal.aborted) return;
      if (blob.size !== job.size)
        throw new ApiError(422, "", "APP_EXPORT_INTEGRITY_FAILED", response.headers.get("x-request-id") ?? undefined);
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download =
        /filename="([a-zA-Z0-9_.-]+\.tar\.gz)"/.exec(response.headers.get("content-disposition") ?? "")?.[1] ??
        job.id + ".tar.gz";
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 60000);
    } catch (error) {
      if (!controller.signal.aborted) {
        setFailure(
          error instanceof ApiError || error instanceof ApiProtocolError ? error : new ApiError(503, "", "UNAVAILABLE"),
        );
        void jobs.refetch();
      }
    } finally {
      transfer.current = undefined;
      setPending(undefined);
    }
  }
  return (
    <Space orientation="vertical" style={{ width: "100%" }} size="middle">
      <Space wrap>
        <Typography.Text type="secondary">{t("console.exportRetention")}</Typography.Text>
        <Button size="small" loading={jobs.isFetching} onClick={() => void jobs.refetch()}>
          {t("common.refresh")}
        </Button>
      </Space>
      {jobs.isPending ? (
        <Spin />
      ) : jobs.error ? (
        <Alert type="error" title={<FailureText failure={jobs.error} />} />
      ) : !jobs.data.enabled ? (
        <Alert type="info" title={t("console.exportStorageDisabled")} />
      ) : !jobs.data.items.length ? (
        <Empty description={t("console.exportEmpty")} />
      ) : (
        jobs.data.items.map((job) => (
          <Card key={job.id} size="small">
            <Space orientation="vertical" style={{ width: "100%", overflowWrap: "anywhere" }}>
              <Typography.Text strong>
                {job.name} · {job.version}
              </Typography.Text>
              <Typography.Text type="secondary">
                {new Date(job.createdAt).toLocaleString(currentLanguage())}
                {job.size !== null && " · " + formatSize(job.size)}
              </Typography.Text>
              <Space wrap>
                {exportStatus(job, now)}
                {canDownload(job, now) && (
                  <Button
                    size="small"
                    type="primary"
                    loading={pending === job.id}
                    disabled={!!pending}
                    onClick={() => void download(job)}
                  >
                    {t("console.exportDownload")}
                  </Button>
                )}
              </Space>
              {job.sha256 && job.status === "ready" && (
                <Typography.Text type="secondary" copyable={{ text: job.sha256 }}>
                  SHA-256 · <bdi>{job.sha256}</bdi>
                </Typography.Text>
              )}
              {(job.status === "failed" || job.status === "cancelled") && (
                <Typography.Text type="secondary">{retryHint(job)}</Typography.Text>
              )}
              {job.errorCode && (
                <FailureText
                  failure={{ code: job.errorCode, requestId: job.requestId, details: { params: job.errorParams } }}
                />
              )}
            </Space>
          </Card>
        ))
      )}
      {!jobs.error && jobs.data?.enabled && (jobs.data.total > pageSize || page > 1) && (
        <Pagination
          simple={{ readOnly: true }}
          current={page}
          pageSize={pageSize}
          total={Math.max(jobs.data.total, (page - 1) * pageSize + 1)}
          showSizeChanger={false}
          onChange={(next) => {
            setFailure(undefined);
            setPage(next);
          }}
        />
      )}
      {failure && !jobs.error && <Alert type="error" title={<FailureText failure={failure} />} />}
    </Space>
  );
}

/** 只在本人打开抽屉后查询，切换工作台或关闭即释放记录与下载。 */
export function RecentExports({ api, ...target }: Props) {
  const permissions = usePermissions();
  const t = useT();
  const [open, setOpen] = useState(false);
  if (!permissions["plugin.export"]) return null;
  return (
    <>
      <Button type="link" onClick={() => setOpen(true)}>
        {t("console.recentExports")}
      </Button>
      <WorkDrawer open={open} onClose={() => setOpen(false)} title={t("console.recentExports")} footer={null}>
        {open && <ExportList key={exportUrl(target)} api={api} target={target} />}
      </WorkDrawer>
    </>
  );
}
