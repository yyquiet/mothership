import { translate, useT } from "@mothership/ui/i18n";
import { useEffect, useRef, useState } from "react";
import { Alert, Button, Modal, Space, Spin, Typography } from "antd";
import { useQueryClient } from "@tanstack/react-query";
import { FailureText, ReloadOutlined, type BrowserApi } from "@mothership/ui";
import type { Summary } from "../contracts";
import { compareRestart, needsRestart, path, restartTicket, version } from "./management";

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
      Number.isSafeInteger(value.serviceRevision) &&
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
  const t = useT();
  const storageKey = "mothership.console.restart." + userId;
  const client = useQueryClient();
  const [ticket, setTicket] = useState(() => restore(storageKey));
  const [confirm, preview] = useState<Summary>();
  const [checking, check] = useState(false);
  const [timeout, expired] = useState(false);
  const [note, notify] = useState<{ type: "error" | "success" | "warning"; text: () => React.ReactNode }>();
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
        // 新进程已上线但扩展仍在退避。保留原目标，手动复查也不能把它当成旧进程。
        if (failures !== "recovering" && (failures || (!next.restart.pending && attempt > 0))) {
          remember(storageKey);
          setTicket(undefined);
          expired(false);
          client.setQueryData([path], next);
          refresh();
          notify(
            !failures
              ? { type: "warning", text: () => t("extensions.consoleStillRunningInTheOriginal") }
              : failures.length
                ? {
                    type: "error",
                    text: () => failures === "bindings" ? t("extensions.bindingRevisionMismatch") :
                      t("extensions.consoleRecoveredTheseExtensionsDidNot") + failures.join(translate("common.listSeparator")) + t("extensions.checkDiagnosticsOrSelectAPrevious"),
                  }
                : { type: "success", text: () => t("extensions.consoleRecoveredAllExtensionStatesVerified") },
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
      const target = restartTicket(confirm);
      remember(storageKey, target);
      retry(1);
      setTicket(target);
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
        notify({ type: "error", text: () => error instanceof Error ? <FailureText failure={error} /> : t("extensions.restartRequestDenied") });
        void client.invalidateQueries({ queryKey: [path] });
      } else setTicket(target);
    } finally {
      submitting.current = false;
      check(false);
      preview(undefined);
    }
  }
  const manual = confirm?.restart.mode === "manual";
  const changes = confirm?.items.filter(needsRestart) ?? [];
  return {
    pending,
    button: mode && mode !== "denied" && (
      <Button
        type={data?.serviceChanges || data?.items.some(needsRestart) ? "primary" : "default"}
        disabled={pending || checking}
        icon={<ReloadOutlined />}
        onClick={() => {
          notify(undefined);
          preview(data);
        }}
      >
        {mode === "manual" ? t("extensions.viewRestartInstructions") : t("extensions.restartConsole")}
      </Button>
    ),
    panel: (
      <>
        {!ticket && note && <Alert showIcon type={note.type} title={note.text()} onClose={() => notify(undefined)} closable />}
        {pending && (timeout || !ticket) && (
          <Alert
            showIcon
            type="warning"
            title={timeout ? t("extensions.restartUnconfirmedCheckYourConnectionOr") : t("extensions.restartingConsole")}
            description={t("extensions.showingTheLastKnownStateChecking")}
            action={
              <Button
                onClick={() => {
                  if (ticket) {
                    expired(false);
                    retry((n) => n + 1);
                  } else void client.invalidateQueries({ queryKey: [path] });
                }}
              >
                {t("extensions.checkStatusAgain")}
              </Button>
            }
          />
        )}
        <Modal
          open={!!ticket && !timeout}
          title={t("extensions.waitingForTheConsole")}
          footer={null}
          closable={false}
          keyboard={false}
          mask={{ closable: false }}
        >
          <Space>
            <Spin />
            {t("extensions.versionsAndDisabledStatesWillBe")}
          </Space>
        </Modal>
        <Modal
          open={!!confirm}
          title={manual ? t("extensions.restartConsoleManually") : t("extensions.restartConsole2")}
          onOk={submit}
          onCancel={() => {
            if (!checking) preview(undefined);
          }}
          okText={manual ? t("extensions.doneCheckStatus") : t("extensions.confirmRestart")}
          confirmLoading={checking}
          cancelButtonProps={{ disabled: checking }}
        >
          <Typography.Paragraph>
            {t("extensions.allOrganizationsWillBrieflyLoseConsole")}
          </Typography.Paragraph>
          <strong>{t("extensions.changeSummary", { count: changes.length + Number(!!confirm?.serviceChanges) })}</strong>
          {confirm?.serviceChanges && <Typography.Paragraph>
            {t("extensions.restartBindings", { revision: confirm.serviceRevision })}
          </Typography.Paragraph>}
          {changes.map((i) => (
            <Typography.Paragraph key={i.id}>
              {i.key}　{version(i, i.generation === null && i.desired ? null : i.running)} → {version(i, i.desired)}
              <br />
              {t("extensions.linkedTo")} {i.bindings} {t("extensions.knowledgeBases")}
              {i.impact && t("extensions.resourcesReferences", { value: i.impact.resources ?? t("extensions.unknownNumber"), value2: i.impact.references ?? t("extensions.unknownNumber") })}
            </Typography.Paragraph>
          ))}
          {!changes.length && !confirm?.serviceChanges && <p>{t("extensions.noPendingExtensionChanges")}</p>}
          {manual ? (
            <Alert
              type="info"
              showIcon
              title={t("extensions.automaticRestartDisabledForThisDeployment")}
              description={t("extensions.askOperationsToRestartTheMothership")}
            />
          ) : (
            <Typography.Text type="secondary">{t("extensions.statusWillBeCheckedAfterRestart")}</Typography.Text>
          )}
        </Modal>
      </>
    ),
  };
}
