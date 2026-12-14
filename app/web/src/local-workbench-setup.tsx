import { type ComponentRef, useEffect, useRef, useState } from "react";
import { Alert, Button, Form, Input, Modal, Radio, Space, Typography } from "antd";
import { WorkDrawer } from "@mothership/ui";
import type { LocalWorkbench, PairingIssuance, TargetOS } from "@mothership/workbenches/contracts";
import { ApiError, type RequestApi } from "./api";
import { localWorkbenchCommand } from "./local-workbench-command";
import { newWorkbenchRequestId, postWorkbench } from "./local-workbench-api";

export type SetupIntent = { kind: "create" } | { kind: "pair" | "rebind" | "resume"; item: LocalWorkbench };

export const osNames = { macos: "macOS", windows: "Windows", linux: "Linux" } satisfies Record<TargetOS, string>;
const detectedOS = (): TargetOS => /windows/i.test(navigator.userAgent) ? "windows" : /mac/i.test(navigator.userAgent) ? "macos" : "linux";

/** Displays a selectable terminal command with clipboard feedback. */
export function WorkbenchCommandText({ command, label = "终端命令", copyLabel = "复制命令" }: {
  command: string; label?: string; copyLabel?: string;
}) {
  const [copied, setCopied] = useState<string>();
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
    setCopied(success ? "已复制" : "请手动复制已选中的命令。");
  }
  return <Space orientation="vertical" style={{ width: "100%" }}>
    <Input.TextArea ref={field} readOnly aria-label={label} value={command} autoSize={{ minRows: 3, maxRows: 7 }}
      style={{ fontFamily: "monospace", overflowWrap: "anywhere" }} onFocus={event => event.currentTarget.select()}/>
    <Space wrap>
      <Button onClick={copyCommand}>{copyLabel}</Button>
      <Typography.Text type="secondary" role="status">{copied}</Typography.Text>
    </Space>
  </Space>;
}

/** Displays issuance secrets only for the lifetime of the current setup drawer. */
export function LocalWorkbenchSetup({ intent, items, base, api, onClose, onSave }: {
  intent: SetupIntent; items: LocalWorkbench[]; base: string; api: RequestApi;
  onClose: () => void; onSave: (item: LocalWorkbench) => Promise<void>;
}) {
  const original = intent.kind === "create" ? undefined : intent.item;
  const [os, setOS] = useState<TargetOS>(() => original?.targetOS ?? detectedOS());
  const [name, setName] = useState("");
  const [issue, setIssue] = useState<string>();
  const [confirm, setConfirm] = useState(false);
  const [pending, setPending] = useState(false);
  const [issuance, setIssuance] = useState<PairingIssuance>();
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
  const expired = issuance && (issuance.pairing.status === "expired" || Date.parse(issuance.pairing.expiresAt) <= now);
  const superseded = !!issuance && !!latest && latest.pairing?.id !== issuance.pairing.id && !paired;
  const title = resume ? "原机恢复" : intent.kind === "rebind" ? "重新绑定本地工作台" : "连接本地 DSH";
  const fresh = !issuance && intent.kind === "create";
  const trimmedName = name.trim();
  const nameLength = [...trimmedName].length;
  const nameValid = nameLength >= 1 && nameLength <= 60 && !/\p{Cc}/u.test(trimmedName);
  const code = !expired && !superseded && !paired ? issuance?.code : undefined;
  const expectedGeneration = issuance?.pairing.expectedGeneration ?? original?.bindingGeneration ?? 0;
  const generationChanged = !!latest && latest.bindingGeneration !== expectedGeneration;
  let command: string | undefined;
  let commandError: string | undefined;
  try {
    if (resume && workbench) {
      command = localWorkbenchCommand({ platform: location.origin, workbench: workbench.id, os: workbench.targetOS, action: "resume" });
    } else if (code && issuance) {
      command = localWorkbenchCommand({ platform: location.origin, workbench: issuance.workbench.id,
        os: issuance.pairing.targetOS, action: "pair", pairing: issuance.pairing.id, code });
    }
  } catch (error) { commandError = (error as Error).message; }

  async function issueCode() {
    if (submitting.current || generationChanged || (fresh && !nameValid)) return;
    const signal = access.current.signal;
    submitting.current = true;
    setPending(true);
    setIssue(undefined);
    const targetOS = issuance?.pairing.targetOS ?? os;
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
        if (!signal.aborted) { setIssuance(result); setNow(Date.now()); setConfirm(false); }
      }
    } catch (error) {
      if (error instanceof ApiError && error.status < 500) attempt.current = undefined;
      if (!signal.aborted) { setIssue((error as Error).message); setConfirm(false); }
    } finally {
      submitting.current = false;
      if (!signal.aborted) setPending(false);
    }
  }

  function submit() {
    if (generationChanged || (fresh && !nameValid)) return;
    if (expectedGeneration > 0 && !issuance) setConfirm(true);
    else void issueCode();
  }

  const commandView = !!issuance || resume;
  const finish = paired || resume || !!command;
  return <>
    <WorkDrawer open title={title} submitting={pending} navigationConfirming={confirm}
      dirty={!commandView && (name !== "" || os !== (original?.targetOS ?? detectedOS()))} onClose={onClose}
      footer={finish ? close => <Button onClick={close}>返回工作台</Button> : undefined}
      submitText={commandView ? "刷新连接命令" : expectedGeneration > 0 ? "继续" : "生成连接命令"}
      submitButtonProps={{ disabled: generationChanged || (fresh && !nameValid) }}
      onSubmit={submit}>
      <Space orientation="vertical" size="middle" style={{ width: "100%" }}>
        {issue && <Alert type="error" title={issue}/>}
        {commandError && <Alert type="error" title={commandError}/>}
        {commandView ? <>
          <Typography.Title level={4}>{workbench?.name}</Typography.Title>
          {paired ? <Alert type="success" title="设备已绑定" description="回到工作台查看 DSH 就绪状态。"/> :
            superseded ? <Alert type="warning" title="此配对码已被替换，请刷新连接命令。"/> :
            expired ? <Alert type="warning" title="配对码已过期，请刷新连接命令。"/> :
            !resume && !issuance?.code ? <Alert type="info" title="此配对码已签发，请刷新以获取新命令。"/> : null}
          {command && <>
            <Typography.Paragraph>
              在{resume ? "原" : "目标"}电脑打开 {((resume ? workbench?.targetOS : issuance?.pairing.targetOS) === "windows") ? "PowerShell" : "终端"}，粘贴并执行命令。
            </Typography.Paragraph>
            <WorkbenchCommandText key={issuance?.pairing.id ?? "resume"} command={command}/>
            {resume ? <Typography.Text type="secondary">如果本机身份文件已清除，请从这张卡片重新绑定。</Typography.Text> :
              <Typography.Text type="secondary">配对有效期至 {new Date(issuance!.pairing.expiresAt).toLocaleString("zh-CN")}，命令仅供本次绑定，请勿转发。</Typography.Text>}
          </>}
        </> : <>
          {original && <Typography.Text strong>{original.name}</Typography.Text>}
          {generationChanged ? <Alert type="warning" title="绑定已变化，请关闭抽屉并从当前卡片重新操作。"/> :
            <Typography.Text type="secondary">{expectedGeneration > 0 ? "选择新电脑的操作系统。" :
              "在要运行 DSH 的电脑上执行命令，绑定后可从工作台打开。"}
            </Typography.Text>}
          {intent.kind === "pair" && original?.pairing?.status === "issued" && <Alert type="info" title="生成新命令后，之前的命令将失效。"/>}
          <Form layout="vertical" disabled={pending} onFinish={submit}>
            {fresh && <Form.Item label="工作台名称" htmlFor="local-workbench-name"
              validateStatus={name && !nameValid ? "error" : undefined}
              help={name && !nameValid ? "请输入 1 至 60 个字符的名称。" : undefined}>
              <Input id="local-workbench-name" placeholder="例如，开发 MacBook" value={name}
                onChange={event => setName(event.target.value)}/>
            </Form.Item>}
            <Form.Item label="目标系统" htmlFor="local-workbench-os">
              <Radio.Group id="local-workbench-os" aria-label="目标系统" value={os} onChange={event => setOS(event.target.value)}
                options={Object.entries(osNames).map(([value, label]) => ({ value, label }))}/>
            </Form.Item>
          </Form>
        </>}
      </Space>
    </WorkDrawer>
    {confirm && <Modal open title={`为「${workbench?.name}」重新绑定？`} confirmLoading={pending}
      okText="确认重新绑定" cancelText="返回" okButtonProps={{ danger: true }} closable={!pending} keyboard={!pending}
      mask={{ closable: !pending }} onOk={() => void issueCode()} onCancel={() => { if (!pending) setConfirm(false); }}>
      新电脑完成配对后，旧设备和已打开的页面将失去平台访问权。项目文件和历史会话需要从原电脑或备份恢复。
    </Modal>}
  </>;
}
