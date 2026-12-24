import { currentLanguage, errorMessage, translate, useIssue, useT } from "@mothership/ui/i18n";
import { type ComponentRef, useEffect, useRef, useState } from "react";
import { Alert, Button, Collapse, Form, Input, Modal, Radio, Space, Typography } from "antd";
import { WorkDrawer } from "@mothership/ui";
import type { LocalWorkbench, PairingIssuance, TargetOS } from "@mothership/workbenches/contracts";
import { ApiError, type RequestApi } from "./api";
import { ManagerDownload } from "./local-workbench-download";
import { localWorkbenchCommand } from "./local-workbench-command";
import { newWorkbenchRequestId, postWorkbench } from "./local-workbench-api";

export type SetupIntent = { kind: "create" } | { kind: "pair" | "rebind" | "resume"; item: LocalWorkbench };

export const osNames = { macos: "macOS", windows: "Windows", linux: "Linux" } satisfies Record<TargetOS, string>;
const detectedOS = (): TargetOS => /windows/i.test(navigator.userAgent) ? "windows" : /mac/i.test(navigator.userAgent) ? "macos" : "linux";

/** Displays a selectable terminal command with clipboard feedback. */
export function WorkbenchCommandText({ command, label = translate("console.terminalCommand"), copyLabel = translate("console.copyCommand") }: {
  command: string; label?: string; copyLabel?: string;
}) {
  const t = useT();
  const [copyResult, setCopyResult] = useState<"copied" | "manual">();
  const field = useRef<ComponentRef<typeof Input.TextArea>>(null);
  async function copyCommand() {
    let success = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(command);
        success = true;
      } else {
        // Intranet HTTP lacks the Clipboard API. Copy the visible field during the click.
        field.current?.focus({ cursor: "all" });
        success = document.execCommand("copy");
      }
    } catch {
      field.current?.focus({ cursor: "all" });
    }
    setCopyResult(success ? "copied" : "manual");
  }
  return <Space orientation="vertical" style={{ width: "100%" }}>
    <Input.TextArea ref={field} readOnly aria-label={label} value={command} autoSize={{ minRows: 3, maxRows: 7 }}
      style={{ fontFamily: "monospace", overflowWrap: "anywhere" }} onFocus={event => event.currentTarget.select()}/>
    <Space wrap>
      <Button onClick={copyCommand}>{copyLabel}</Button>
      <Typography.Text type="secondary" role="status">
        {copyResult && t(copyResult === "copied" ? "common.copied" : "console.copyTheSelectedCommandManually")}
      </Typography.Text>
    </Space>
  </Space>;
}

/** Displays issuance secrets only for the lifetime of the current setup drawer. */
export function LocalWorkbenchSetup({ intent, items, base, api, onClose, onSave }: {
  intent: SetupIntent; items: LocalWorkbench[]; base: string; api: RequestApi;
  onClose: () => void; onSave: (item: LocalWorkbench) => Promise<void>;
}) {
  const t = useT();
  const original = intent.kind === "create" ? undefined : intent.item;
  const [os, setOS] = useState<TargetOS>(() => original?.targetOS ?? detectedOS());
  const [name, setName] = useState("");
  const [issue, setIssue] = useIssue();
  const [confirm, setConfirm] = useState(false);
  const [pending, setPending] = useState(false);
  const [issuance, setIssuance] = useState<PairingIssuance>();
  const [autoDownload, setAutoDownload] = useState(false);
  const [now, setNow] = useState(Date.now);
  const access = useRef(new AbortController());
  const submitting = useRef(false);
  const attempt = useRef<{ input: string; key: string } | undefined>(undefined);
  useEffect(() => () => { access.current.abort(); }, []);
  useEffect(() => {
    if (!issuance) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, Date.parse(issuance.pairing.expiresAt) - Date.now()));
    return () => clearTimeout(timer);
  }, [issuance]);

  const currentId = issuance?.workbench.id ?? original?.id;
  const latest = items.find(item => item.id === currentId);
  const workbench = latest ?? issuance?.workbench ?? original;
  const resume = intent.kind === "resume";
  const paired = !!issuance && !!latest && latest.bindingGeneration > issuance.pairing.expectedGeneration;
  const expired = issuance && (issuance.pairing.status === "expired" || latest?.pairing?.status === "expired" ||
    Date.parse(issuance.pairing.expiresAt) <= now);
  const superseded = issuance && !paired && (latest?.pairing?.id !== issuance.pairing.id || latest.pairing.status === "superseded");
  const title = resume ? t("console.restoreOnOriginalDevice") : intent.kind === "rebind" ? t("console.rebindLocalWorkspace") : t("console.connectLocalDsh");
  const fresh = !issuance && intent.kind === "create";
  const trimmedName = name.trim();
  const nameLength = [...trimmedName].length;
  const nameValid = nameLength >= 1 && nameLength <= 60 && !/\p{Cc}/u.test(trimmedName);
  const targetOS = issuance?.pairing.targetOS ?? os;
  // A rebind may target a different OS. The issuance carries that target’s capabilities.
  const manager = issuance ? issuance.workbench.canDownloadManager : latest?.canDownloadManager;
  const regenerate = manager && (!!issuance || (intent.kind === "pair" && targetOS === latest?.targetOS));
  const expectedGeneration = issuance?.pairing.expectedGeneration ?? original?.bindingGeneration ?? 0;
  const generationChanged = !!latest && latest.bindingGeneration !== expectedGeneration;
  const accessible = fresh || latest?.allowedActions.includes(resume ? "resume" : expectedGeneration > 0 ? "rebind" : "pair");
  const code = accessible && !expired && !superseded && !generationChanged && issuance?.pairing.status === "issued" ? issuance.code : undefined;
  let command: string | undefined;
  let commandError: string | undefined;
  try {
    if (resume && accessible && !generationChanged && workbench) {
      command = localWorkbenchCommand({ platform: location.origin, workbench: workbench.id, os: workbench.targetOS, action: "resume" });
    } else if (code && issuance) {
      command = localWorkbenchCommand({ platform: location.origin, workbench: issuance.workbench.id,
        os: issuance.pairing.targetOS, action: "pair", pairing: issuance.pairing.id, code });
    }
  } catch (error) { commandError = errorMessage(error as Error); }

  async function issueCode() {
    if (!accessible || submitting.current || generationChanged || (fresh && !nameValid)) return;
    const signal = access.current.signal;
    submitting.current = true;
    setPending(true);
    setIssue(undefined);
    const path = fresh ? base + "/local" : base + "/" + workbench!.id + "/pairings";
    const body = fresh ? { name: trimmedName, targetOS } : expectedGeneration === 0
      ? { purpose: "initial", expectedGeneration, targetOS }
      : { purpose: "rebind", expectedGeneration, targetOS, confirmRebind: true };
    const input = JSON.stringify([path, body]);
    const key = attempt.current?.input === input ? attempt.current.key : newWorkbenchRequestId();
    attempt.current = { input, key };
    try {
      const result = await postWorkbench<PairingIssuance>(api, path, body, key, signal);
      attempt.current = undefined;
      if (!signal.aborted) {
        await onSave(result.workbench);
        if (!signal.aborted) {
          setAutoDownload(!!regenerate);
          setIssuance(result);
          setNow(Date.now());
          setConfirm(false);
        }
      }
    } catch (error) {
      if (error instanceof ApiError && error.status < 500) attempt.current = undefined;
      if (!signal.aborted) { setIssue(error as Error); setConfirm(false); }
    } finally {
      submitting.current = false;
      if (!signal.aborted) setPending(false);
    }
  }

  function submit() {
    if (!accessible || generationChanged || (fresh && !nameValid)) return;
    if (expectedGeneration > 0 && !issuance) setConfirm(true);
    else void issueCode();
  }

  const commandView = !!issuance || resume;
  const finish = paired || resume || !!command || !accessible;
  const submitText = regenerate ? t("console.regenerateManager")
    : commandView ? t("console.refreshCommand")
    : fresh || manager || expectedGeneration > 0 ? t("console.continue") : t("console.generateCommand");
  const expires = issuance && new Date(issuance.pairing.expiresAt).toLocaleString(currentLanguage());
  const instructions = command && <>
    <Typography.Paragraph>
      {t("console.pairDevice", {
        computer: resume ? t("console.original") : t("console.target"),
        terminal: targetOS === "windows" ? "PowerShell" : t("console.terminal"),
      })}
    </Typography.Paragraph>
    <WorkbenchCommandText key={issuance?.pairing.id ?? "resume"} command={command}/>
  </>;
  return <>
    <WorkDrawer open title={title} submitting={pending} navigationConfirming={confirm}
      dirty={!commandView && (name !== "" || os !== (original?.targetOS ?? detectedOS()))} onClose={onClose}
      footer={finish ? close => <Button onClick={close}>{t("console.backToWorkspace2")}</Button> : undefined}
      submitText={submitText}
      submitButtonProps={{ autoInsertSpace: false, disabled: !accessible || generationChanged || (fresh && !nameValid) }}
      onSubmit={submit}>
      <Space orientation="vertical" size="middle" style={{ width: "100%" }}>
        {issue && <Alert type="error" title={issue}/>}
        {commandError && <Alert type="error" title={commandError}/>}
        {(!accessible || (resume && generationChanged)) && !paired ? <Alert type="warning" title={t("console.workspaceStatusChangedCloseAndCheck")}/> : commandView ? <>
          <Typography.Title level={4} style={{ overflowWrap: "anywhere" }}>{workbench?.name} · {osNames[targetOS]}</Typography.Title>
          {paired ? <Alert type="success" title={t("console.devicePaired")} description={t("console.returnToTheWorkspaceToCheck")}/> :
            superseded ? <Alert type="warning" title={manager ? t("console.managerPairingReplaced") : t("console.pairingCodeReplacedRefreshTheCommand")}/> :
            expired ? <Alert type="warning" title={manager ? t("console.managerPairingExpired") : t("console.pairingCodeExpiredRefreshTheCommand")}/> :
            !resume && !code ? <Alert type="info" title={manager ? t("console.regenerateManagerHelp") : t("console.pairingCodeAlreadyIssuedRefreshFor")}/> : null}
          {command && workbench && (manager ? <>
            <Typography.Text>{resume ? t("console.managerResume") : t("console.managerPairing", { expires })}</Typography.Text>
            <ManagerDownload key={issuance?.pairing.id ?? "resume"} api={api} item={workbench} issuance={issuance} autoDownload={autoDownload}/>
            {resume && <Typography.Text type="secondary">{t("console.ifTheLocalIdentityFileWas")}</Typography.Text>}
            <Collapse size="small" items={[{ key: "commands", label: t("console.managerAdvanced"), children: instructions }]}/>
          </> : <>
            {instructions}
            <Typography.Text type="secondary">{resume ? t("console.ifTheLocalIdentityFileWas") : t("console.pairingExpiry", { expires })}</Typography.Text>
          </>)}
        </> : <>
          {original && <Typography.Text strong style={{ overflowWrap: "anywhere" }}>{original.name}</Typography.Text>}
          {generationChanged ? <Alert type="warning" title={t("console.bindingChangedCloseThisPanelAnd")}/> :
            <Typography.Text type="secondary">{expectedGeneration > 0 ? t("console.selectTheNewComputersOperatingSystem") :
              fresh || manager ? t("console.chooseLocalSystem") : t("console.runTheCommandOnTheComputer")}
            </Typography.Text>}
          {intent.kind === "pair" && original?.pairing?.status === "issued" && <Alert type="info"
            title={manager ? t("console.regenerateManagerHelp") : t("console.generatingANewCommandInvalidatesThe")}/>}
          <Form layout="vertical" disabled={pending} onFinish={submit}>
            {fresh && <Form.Item label={t("console.workspaceName")} htmlFor="local-workbench-name"
              validateStatus={name && !nameValid ? "error" : undefined}
              help={name && !nameValid ? t("console.enterANameWith160") : undefined}>
              <Input id="local-workbench-name" placeholder={t("console.eGDevelopmentMacbook")} value={name}
                onChange={event => setName(event.target.value)}/>
            </Form.Item>}
            <Form.Item label={t("console.targetSystem")} htmlFor="local-workbench-os">
              <Radio.Group id="local-workbench-os" aria-label={t("console.targetSystem")} value={os} onChange={event => setOS(event.target.value)}
                options={Object.entries(osNames).map(([value, label]) => ({ value, label }))}/>
            </Form.Item>
          </Form>
        </>}
      </Space>
    </WorkDrawer>
    {confirm && <Modal open title={t("console.rebind", { name: workbench?.name })} confirmLoading={pending}
      okText={t("console.confirmRebinding")} cancelText={t("console.back")} okButtonProps={{ danger: true }} closable={!pending} keyboard={!pending}
      mask={{ closable: !pending }} onOk={() => void issueCode()} onCancel={() => { if (!pending) setConfirm(false); }}>
      {t("console.afterPairingTheOldDeviceAnd")}
    </Modal>}
  </>;
}
