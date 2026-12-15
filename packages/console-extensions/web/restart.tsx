import { useEffect, useRef, useState } from "react";
import { Alert, Button, Modal, Space, Spin, Typography } from "antd";
import { useQueryClient } from "@tanstack/react-query";
import { ReloadOutlined, type BrowserApi } from "@mothership/ui";
import type { Summary } from "../contracts";
import { compareRestart, path, restartRequiredChange, restartTicket, version } from "./management";

type Ticket = ReturnType<typeof restartTicket>;
function remember(storageKey: string, ticket?: Ticket) {
  try {
    if (ticket) sessionStorage.setItem(storageKey, JSON.stringify(ticket));
    else sessionStorage.removeItem(storageKey);
  } catch {
    /* Storage may be disabled. The mounted view can still poll. */
  }
}
function restore(storageKey: string): Ticket | undefined {
  try {
    const value = JSON.parse(sessionStorage.getItem(storageKey) ?? "null");
    if (
      value &&
      Number.isFinite(value.at) &&
      typeof value.bootId === "string" &&
      Array.isArray(value.targets) &&
      value.targets.every(
        (t: Ticket["targets"][number]) => typeof t?.key === "string" && (typeof t.desired === "string" || t.desired === null),
      )
    )
      return value;
  } catch {
    /* Discard an incomplete session checkpoint. */
  }
}

/** Confirm the exact intent shown, then only poll. A lost response must never submit a second restart. */
export function useRestart(api: BrowserApi, userId: string, data?: Summary) {
  const storageKey = "mothership.console.restart." + userId;
  const client = useQueryClient();
  const [ticket, setTicket] = useState(() => restore(storageKey));
  const [confirm, preview] = useState<Summary>();
  const [checking, check] = useState(false);
  const [timeout, expired] = useState(false);
  const [note, notify] = useState<{ type: "error" | "success" | "warning"; text: string }>();
  const submitting = useRef(false);
  const [attempt, retry] = useState(0);
  const mode = data?.restart.mode;
  const pending = !!ticket || !!data?.restart.pending;
  const refresh = () => {
    for (const key of ["extension-catalog", "/api/extension-resource-types", path + "/directory-status"])
      void client.invalidateQueries({ queryKey: [key] });
    window.dispatchEvent(new Event("mothership:appearance-change"));
  };
  useEffect(() => {
    if (!ticket) return;
    let active = true;
    const controller = new AbortController();
    const deadline = attempt ? Date.now() + 15000 : ticket.at + 60000;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const next = await api<Summary>(path, "GET", undefined, AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]));
        if (!active) return;
        const failures = compareRestart(ticket!, next);
        if (failures || (!next.restart.pending && attempt > 0)) {
          remember(storageKey);
          setTicket(undefined);
          expired(false);
          client.setQueryData([path], next);
          refresh();
          notify(
            !failures
              ? { type: "warning", text: "控制台仍在原进程运行，未确认重启。请核对当前状态。" }
              : failures.length
                ? {
                    type: "error",
                    text: "控制台已恢复，但以下扩展未按预期生效：" + failures.join("、") + "。请查看诊断或选择历史版本。",
                  }
                : { type: "success", text: "控制台已恢复，已核对全部扩展的运行状态。" },
          );
          return;
        }
      } catch {
        /* A connection gap is expected during controlled shutdown. */
      }
      if (!active) return;
      if (Date.now() >= deadline) {
        expired(true);
        return;
      }
      timer = setTimeout(poll, 1500);
    }
    timer = setTimeout(poll, attempt ? 0 : 1000);
    return () => {
      active = false;
      controller.abort();
      clearTimeout(timer);
    };
  }, [api, client, ticket, attempt, storageKey]);
  async function submit() {
    if (!confirm || submitting.current) return;
    if (confirm.restart.mode === "manual") {
      preview(undefined);
      remember(storageKey);
      retry(1);
      setTicket(restartTicket(confirm));
      return;
    }
    submitting.current = true;
    check(true);
    const target = restartTicket(confirm);
    remember(storageKey, target);
    notify(undefined);
    retry(0);
    try {
      await api(
        path + "/restart",
        "POST",
        { requestId: target.requestId, bootId: target.bootId, snapshot: confirm.restart.snapshot },
        AbortSignal.timeout(10000),
      );
      setTicket(target);
    } catch (error) {
      const status = (error as { status?: number })?.status;
      if (status && status >= 400 && status < 500) {
        remember(storageKey);
        notify({ type: "error", text: error instanceof Error ? error.message : "重启请求被拒绝" });
        void client.invalidateQueries({ queryKey: [path] });
      } else setTicket(target);
    } finally {
      submitting.current = false;
      check(false);
      preview(undefined);
    }
  }
  const manual = confirm?.restart.mode === "manual";
  const changes = confirm?.items.filter(restartRequiredChange) ?? [];
  const hasRestartChanges = !!data?.items.some(restartRequiredChange);
  return {
    pending,
    button: mode && mode !== "denied" && (
      <Button
        type={hasRestartChanges ? "primary" : "default"}
        disabled={pending || checking}
        icon={<ReloadOutlined />}
        onClick={() => {
          notify(undefined);
          preview(data);
        }}
      >
        {mode === "manual" ? "查看重启指引" : "重启控制台"}
      </Button>
    ),
    panel: (
      <>
        {!ticket && note && <Alert showIcon type={note.type} title={note.text} onClose={() => notify(undefined)} closable />}
        {pending && (timeout || !ticket) && (
          <Alert
            showIcon
            type="warning"
            title={timeout ? "重启结果未知，请先检查连接或联系运维" : "控制台正在重启"}
            description="页面显示的是上次读取的状态。重新检查只查询结果，不会再次重启。"
            action={
              <Button
                onClick={() => {
                  if (ticket) {
                    expired(false);
                    retry((n) => n + 1);
                  } else void client.invalidateQueries({ queryKey: [path] });
                }}
              >
                重新检查状态
              </Button>
            }
          />
        )}
        <Modal
          open={!!ticket && !timeout}
          title="正在等待控制台恢复"
          footer={null}
          closable={false}
          keyboard={false}
          mask={{ closable: false }}
        >
          <Space>
            <Spin />
            重新连接后将核对运行版本及停用状态，请勿重复重启。
          </Space>
        </Modal>
        <Modal
          open={!!confirm}
          title={manual ? "手动重启控制台" : "重启控制台？"}
          onOk={submit}
          onCancel={() => {
            if (!checking) preview(undefined);
          }}
          okText={manual ? "已操作，检查状态" : "确认重启"}
          confirmLoading={checking}
          cancelButtonProps={{ disabled: checking }}
        >
          <Typography.Paragraph>
            所有组织将短暂无法访问控制台，工作台连接也可能中断。请先保存正在编辑的内容。
          </Typography.Paragraph>
          <strong>本次变更（{changes.length}）</strong>
          {changes.some(i => i.failure && i.running) && (
            <Alert type="warning" showIcon title="重启后旧版本可能下线"
              description="重启只尝试期望版本。若再次激活失败，扩展将不可用，不会自动回退。需要保留旧版时，请取消重启并在扩展详情中选择当前版本。" />
          )}
          {changes.map((i) => (
            <Typography.Paragraph key={i.id}>
              {i.key}　{version(i, i.running)} → {version(i, i.desired)}
              {i.failure && <Typography.Text type="danger">　上次失败：{i.failure}</Typography.Text>}
              <br />
              关联 {i.bindings} 个知识库
              {i.impact && `，${i.impact.resources ?? "未知数量"} 份资源，${i.impact.references ?? "未知数量"} 个引用`}
            </Typography.Paragraph>
          ))}
          {!changes.length && <p>当前没有待生效的扩展变更。</p>}
          {manual ? (
            <Alert
              type="info"
              showIcon
              title="此部署未启用自动重启"
              description="请由运维重启 Mothership 控制层服务。默认 Compose 部署仅需重启 mothership 服务。完成后点击下方按钮核对状态。"
            />
          ) : (
            <Typography.Text type="secondary">重启后将自动检查运行状态，不会自动回退失败的包。</Typography.Text>
          )}
        </Modal>
      </>
    ),
  };
}
