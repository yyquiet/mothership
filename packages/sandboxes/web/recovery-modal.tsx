import { FailureText } from "@mothership/ui";
import { useT } from "@mothership/ui/i18n";
import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Checkbox, Empty, Modal, Space, Spin, Tag } from "antd";
import { useEffect, useRef, useState } from "react";
import type { Api } from "./types";
import "./recovery.css";

type Item = {
  id: string; instanceId: string; providerId: string; memberName: string; organizationName: string;
  poolId: string; poolName: string; nodeId: string; nodeName: string;
};
type Scan = { items: Item[]; incomplete: string[]; poolCount: number; nodeCount: number };
type Result = { phase: "queued" | "starting" | "checking" | "ready" | "running" | "failed"; error?: Error };

function transientProbeFailure(error: unknown): error is Error {
  if (!(error instanceof Error)) return false;
  if ("status" in error && typeof error.status === "number")
    return [408, 502, 503, 504].includes(error.status);
  return error instanceof TypeError || error.name === "TimeoutError";
}

/** Only the read-only probe can be retried. A slow response shares the same deadline as the next poll. */
async function waitForWorkspace(api: Api, url: string, mounted: { current: boolean }) {
  const deadline = Date.now() + 30_000;
  const signal = AbortSignal.timeout(30_000);
  let lastError: Error | undefined;
  while (mounted.current && !signal.aborted && Date.now() < deadline) {
    try {
      const response = await api<{ ready: boolean }>(url, "GET", undefined, signal);
      if (response.ready) return true;
      lastError = undefined;
    } catch (error) {
      if (signal.aborted) break;
      if (!transientProbeFailure(error)) throw error;
      lastError = error;
    }
    const remaining = deadline - Date.now();
    if (remaining > 0) await new Promise(resolve => setTimeout(resolve, Math.min(1200, remaining)));
  }
  if (lastError) throw lastError;
  return false;
}

function groups(rows: Item[], key: "poolId" | "nodeId") {
  const map = new Map<string, Item[]>();
  for (const row of rows) {
    if (!map.has(row[key])) map.set(row[key], []);
    map.get(row[key])!.push(row);
  }
  return [...map.values()];
}

/** The scan is a snapshot. Never replace the selection on focus, locale changes or partial completion. */
export function RecoveryModal({ api, base, onClose, onDone }: {
  api: Api; base: string; onClose: () => void; onDone: () => Promise<unknown>;
}) {
  const t = useT();
  const [omitted, setOmitted] = useState(new Set<string>());
  const [batch, setBatch] = useState<Item[]>();
  const [results, setResults] = useState<Record<string, Result>>({});
  const [busy, setBusy] = useState(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const scan = useQuery({ queryKey: ["workspace-recovery", base], queryFn: () => api<Scan>(base + "/recovery-candidates"),
    gcTime: 0, staleTime: Infinity, retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false });
  const rows = batch ?? scan.data?.items ?? [];
  const selected = rows.filter(row => !omitted.has(row.id));
  const count = (phase: Result["phase"]) => rows.filter(row => results[row.id]?.phase === phase).length;
  const failed = rows.filter(row => results[row.id]?.phase === "failed");
  const done = count("ready") + count("running") + failed.length;

  function checkbox(items: Item[], label: string) {
    if (batch) return label;
    const n = items.filter(row => !omitted.has(row.id)).length;
    return <Checkbox checked={n === items.length} indeterminate={n > 0 && n < items.length}
      onChange={event => {
        const next = new Set(omitted);
        for (const row of items) {
          if (event.target.checked) next.delete(row.id);
          else next.add(row.id);
        }
        setOmitted(next);
      }}>{label}</Checkbox>;
  }
  async function run(items: Item[]) {
    if (busy || !items.length) return;
    setBusy(true);
    setBatch(batch ?? items);
    const update = (id: string, phase: Result["phase"], error?: Error) =>
      setResults(prev => ({ ...prev, [id]: { phase, error } }));
    for (const item of items) update(item.id, "queued");
    const queue = items.values();
    async function worker() {
      for (const { id, instanceId } of queue) {
        if (!mounted.current) return;
        const path = base + "/workspaces/" + encodeURIComponent(id);
        update(id, "starting");
        try {
          const { changed } = await api<{ changed: boolean }>(path + "/start", "POST", { instanceId });
          update(id, "checking");
          const ready = await waitForWorkspace(api, path + "/readiness?instanceId=" + encodeURIComponent(instanceId), mounted);
          update(id, ready ? (changed ? "ready" : "running") : "failed");
        } catch (error) {
          update(id, "failed", error instanceof Error ? error : new Error());
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(3, items.length) }, worker));
    setBusy(false);
    void onDone();
  }
  function status(row: Item) {
    const result = results[row.id];
    if (!result) return <Tag>{t("sandboxes.recoveryExited")}</Tag>;
    if (result.phase === "failed") return <Tag color="error">{t("common.failed")}</Tag>;
    const labels = { starting: t("sandboxes.starting"), queued: t("sandboxes.recoveryWaiting"),
      checking: t("sandboxes.recoveryChecking"), ready: t("sandboxes.recoveryReady"), running: t("sandboxes.recoveryRunning") };
    return <Tag color={["ready","running"].includes(result.phase) ? "success" : "processing"}>{labels[result.phase]}</Tag>;
  }
  const title = !batch ? t("sandboxes.recoverTitle") : busy ? t("sandboxes.recoveringTitle") : t("sandboxes.recoveryResults");
  return <Modal open width={760} title={title} onCancel={onClose} closable={!busy} keyboard={!busy} mask={{ closable: false }}
    footer={<div className="ms-recovery-footer">
      <span>{!batch && rows.length > 0 && t("sandboxes.recoverySelected", { selected: selected.length, total: rows.length })}</span>
      <Space wrap>
        {!busy && <Button onClick={onClose}>{batch || !rows.length ? t("common.close") : t("common.cancel")}</Button>}
        {!batch && rows.length > 0 && <Button type="primary" disabled={!selected.length} onClick={() => void run(selected)}>
          {t("sandboxes.recoveryConfirm", { total: selected.length })}</Button>}
        {batch && !busy && failed.length > 0 && <Button type="primary" onClick={() => void run(failed)}>{t("common.retryFailedItemsOnly")}</Button>}
      </Space>
    </div>}>
    <div className="ms-recovery">
      {scan.isPending ? <Space><Spin/>{t("sandboxes.recoveryScan")}</Space> :
        scan.error ? <Alert type="error" title={<FailureText failure={scan.error}/>} action={<Button onClick={() => void scan.refetch()}>{t("common.retry")}</Button>}/> :
        <>
          <div aria-live="polite">{!batch ? t("sandboxes.recoveryScope", { pools: scan.data.poolCount, nodes: scan.data.nodeCount, total: rows.length }) :
            busy ? t("sandboxes.recoveryProgress", { done, total: rows.length }) :
            t("sandboxes.recoverySummary", { ok: count("ready"), running: count("running"), failed: failed.length })}</div>
          {!batch && scan.data.incomplete.length > 0 && <Alert type="warning" title={t("sandboxes.recoveryPartial")}
            description={scan.data.incomplete.map(name => <div key={name}>{name}</div>)}/>}
          {!rows.length ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t("sandboxes.recoveryEmpty")}/> :
            <div className="ms-recovery-list">
              <div className="ms-recovery-row ms-recovery-head">
                <div>{checkbox(rows, batch ? t("common.member") : t("sandboxes.recoveryAll"))}</div>
                <span>{t("common.organization")}</span><span>{t("sandboxes.instanceId")}</span>
                <span>{batch ? t("sandboxes.recoveryState") : t("common.status")}</span>
              </div>
              {groups(rows, "poolId").map(pool => <section key={pool[0]!.poolId}>
                <div className="ms-recovery-pool">{checkbox(pool, pool[0]!.poolName)} <small>({pool.length})</small></div>
                {groups(pool, "nodeId").map(node => <section key={node[0]!.nodeId}>
                  <div className="ms-recovery-node">{checkbox(node, node[0]!.nodeName)} <small>({node.length})</small></div>
                  {node.map(item => {
                    const result = results[item.id];
                    return <div key={item.id} className="ms-recovery-row">
                      <div>{checkbox([item], item.memberName)}</div><span>{item.organizationName}</span>
                      <code title={item.providerId}>{item.providerId.slice(0, 8)}</code><div>{status(item)}</div>
                      {result?.phase === "failed" && <div className="ms-recovery-failure">{result.error ?
                        <FailureText failure={result.error}/> : t("sandboxes.recoveryTimeout")}</div>}
                    </div>;
                  })}
                </section>)}
              </section>)}
            </div>}
          {!batch && rows.length > 0 && <small>{t("sandboxes.recoveryHint")}</small>}
        </>}
    </div>
  </Modal>;
}
