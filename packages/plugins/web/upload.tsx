import { InspectionNotes } from "./inspection-notes";
import { currentLanguage, translate, useT } from "@mothership/ui/i18n";
import { newRequestId } from "@mothership/api/client";
import { DependencyWarnings, OrganizationScope } from "@mothership/publications/web";
import { FailureText, ArrowUpOutlined, CheckOutlined, ReloadOutlined, WorkDrawer, type BrowserApi } from "@mothership/ui";
import { useMutation } from "@tanstack/react-query";
import { Alert, Button, Checkbox, Input, Modal, Space, Tag, Typography } from "antd";
import { useRef, useState } from "react";
import type { PluginUploadPreview } from "../contracts";
import { pluginWarnings, pluginComponentCount, pluginDisplayFields } from "./localization";
import { formatPluginBytes } from "./files";
import { pluginAdminApi } from "./resource";
import { inspectPlugins, publishPlugins, remainingUploads, retryableUpload, uploadSelection, type UploadItem } from "./upload-queue";

function characterLimit(max: number) {
  return { max, strategy: (value: string) => Array.from(value).length,
    exceedFormatter: (value: string) => Array.from(value).slice(0, max).join("") };
}

function Scope({ api, current }: { api: BrowserApi; current: PluginUploadPreview["current"] }) {
  const t = useT();
  return current ? <>{current.enabled ? t("common.enabled") : t("common.disabled")} · <OrganizationScope api={api}
    organizationIds={current.organizationIds} userIds={current.userIds}/></> : <>{t("plugins.disabledNoAccess")}</>;
}

function UpdateImpact({ current }: { current: PluginUploadPreview["current"] }) {
  const t = useT();
  return current?.enabled && current.withdrawnAt ? <Typography.Text type="warning">
    {t("plugins.currentVersionUnlistedAuthorizedMembersWill")}
  </Typography.Text> : null;
}

function PreviewFields({ item, disabled, update }: {
  item: UploadItem; disabled: boolean; update: (item: UploadItem) => void;
}) {
  const t = useT();
  const { preview, key, name, notes } = item;
  if (!preview) return null;
  const { definition } = preview;
  const { description } = pluginDisplayFields(definition);
  const invalid = !name.trim() || Array.from(name.trim()).length > 120;
  return <div className="plugin-upload-fields">
    <dl>
      <dt>{t("plugins.pluginPackage")}</dt><dd>{item.file.name}</dd>
      {description && <><dt>{t("plugins.pluginDescription")}</dt><dd>{description}</dd></>}
      <dt>{t("plugins.components")}</dt><dd>{definition.components?.items.map(row => row.name).join(translate("common.listSeparator")) || pluginComponentCount(definition.components)}</dd>
      <dt>{t("plugins.enterpriseResources")}</dt><dd>{definition.dependencies.map(row =>
        <div key={row.kind + row.resourceId}>{row.kind} · {row.resourceId} · {row.versionId}</div>)}
        {!definition.dependencies.length && t("plugins.noPinnedDependencies")}</dd>
    </dl>
    <details><summary>{t("plugins.compatibilityAndFileSummary")}</summary>
      <div>{definition.dshRangeInferred ? t("plugins.inspectionTarget") : "DSH"} {definition.dshRange} · {definition.files.length} {t("common.files")} {definition.bundledDependencies.length} {t("plugins.bundledDependencies2")}</div>
      <code>SHA-256　{definition.sha256}</code>
      <small className="ms-cell-note">{t("plugins.previewExpires")} {new Date(preview.expiresAt).toLocaleString(currentLanguage())}</small>
    </details>
    <label htmlFor={key}>{t("plugins.displayName")}</label>
    <Input id={key} disabled={disabled} value={name} count={characterLimit(120)} status={invalid ? "error" : undefined}
      onChange={e => update({ ...item, name: e.target.value })}/>
    {invalid && <Typography.Text type="danger">{t("plugins.use1120Characters")}</Typography.Text>}
    <label htmlFor={key + "-notes"}>{t("plugins.releaseNotesOptional")}</label>
    <Input.TextArea id={key + "-notes"} disabled={disabled} rows={2} value={notes} count={characterLimit(2000)}
      onChange={e => update({ ...item, notes: e.target.value })}/>
  </div>;
}

function UploadRow({ api, item, duplicate, busy, update, remove, replace }: {
  api: BrowserApi; item: UploadItem; duplicate: boolean; busy: boolean; update: (item: UploadItem) => void;
  remove: () => void; replace: (file: File, keepEdits?: boolean) => void;
}) {
  const t = useT();
  const [expanded, setExpanded] = useState(false);
  const replacement = useRef<HTMLInputElement>(null);
  const { preview, file, checked, retryInput } = item;
  const issue = duplicate ? t("plugins.duplicatePackageNameInBatchKeep") : item.issue;
  const label = item.name.trim() || file.name;
  return <article>
    <div className="plugin-upload-line">
      <div>
        <div className="plugin-section-heading">
          <Checkbox aria-label={t("plugins.selectPackage", { name: label })} disabled={busy || !!issue || !preview} checked={!!preview && !issue && checked}
            onChange={e => update({ ...item, checked: e.target.checked })}><strong>{label}</strong></Checkbox>
          {preview && <Typography.Text type="secondary">{preview.current && "v" + preview.current.packageVersion + " → "}v{preview.definition.packageVersion}</Typography.Text>}
          {issue ? <Tag color="error">{t("plugins.checkFailed")}</Tag> : !preview ? <Tag>{t("plugins.checking")}</Tag>
            : preview.current ? <Tag color="warning">{t("plugins.update")}</Tag> : <Tag color="success">{t("plugins.firstRelease")}</Tag>}
        </div>
        <div className="ms-cell-note plugin-upload-note">{preview && preview.definition.packageName + " · "}{duplicate && file.name + " · "}{formatPluginBytes(file.size)}</div>
        {preview?.current && <div className="ms-cell-note plugin-upload-note">
          {t("plugins.keepStatusAndGrants")} <Scope api={api} current={preview.current}/>
          <div><UpdateImpact current={preview.current}/></div>
        </div>}
      </div>
      <Space size={8} wrap>
        {item.issue && !duplicate && <>
          <input ref={replacement} hidden type="file" accept=".tgz" onChange={e => { if (e.target.files?.[0]) replace(e.target.files[0]); }}/>
          <Button type="link" disabled={busy} onClick={() => replace(file, true)}>{t("plugins.checkAgain")}</Button>
          <Button type="link" disabled={busy} onClick={() => replacement.current?.click()}>{t("plugins.replaceFile")}</Button>
        </>}
        {preview && !item.issue && <Button type="link" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? t("plugins.collapse") : retryInput || duplicate ? t("common.view") : t("plugins.viewAndEdit")}
        </Button>}
        <Button type="link" disabled={busy} aria-label={t("plugins.removeFile", { name: file.name })} onClick={remove}>{t("common.remove")}</Button>
      </Space>
    </div>
    {issue && <div className="plugin-upload-note"><Typography.Text type="danger">{!duplicate && item.diagnostic ? <FailureText failure={item.diagnostic} summary={issue}/> : issue}</Typography.Text></div>}
    {retryInput && <Typography.Text type="warning">{t("plugins.publicationUnconfirmedResubmitToVerifyThe")}</Typography.Text>}
    <InspectionNotes definition={preview?.definition}/>
    <DependencyWarnings warnings={pluginWarnings(preview)}/>
    {expanded && !item.issue && <PreviewFields item={item} disabled={busy || !!retryInput || duplicate} update={update}/>}
  </article>;
}

function PublishConfirmation({ selected, skipped, cancel, confirm }: {
  selected: UploadItem[]; skipped: number; cancel: () => void; confirm: () => void;
}) {
  const t = useT();
  const updates = selected.filter(item => item.preview?.current).length;
  return <Modal open className="plugin-break plugin-review-modal" title={t("plugins.publishPluginsDirectly", { value: selected.length })}
    onCancel={cancel} cancelText={t("common.cancel")} onOk={confirm} okText={t("common.publish")}>
    {t("plugins.thisSkipsSubmissionReviewVerifyThat")}
    <div className="plugin-upload-summary">
      {selected.map(({ key, name, preview }) => preview && <div className="plugin-upload-line" key={key}>
        <div><strong>{name.trim()}</strong><small className="ms-cell-note">{preview.definition.packageName}</small></div>
        <span>v{preview.definition.packageVersion} · {preview.current ? t("plugins.update") : t("plugins.firstRelease2")}</span>
        <UpdateImpact current={preview.current}/>
        <DependencyWarnings warnings={pluginWarnings(preview)}/>
      </div>)}
    </div>
    {updates < selected.length && <div>{selected.length - updates} {t("plugins.newPluginsStartDisabledWithNo")}</div>}
    {updates > 0 && <div>{updates} {t("plugins.updatesKeepGrantsAndActivation")}</div>}
    {skipped > 0 && <div>{t("plugins.remaining")} {skipped} {t("plugins.willBeSkipped")}</div>}
  </Modal>;
}

/** One confirmation covers only the selected previews. Each package receives its own immutable receipt. */
export function PluginUploadDrawer({ api, onClose, onPublished }: {
  api: BrowserApi; onClose: () => void; onPublished: () => void;
}) {
  const t = useT();
  const [items, setItems] = useState<UploadItem[]>([]);
  const [dialog, setDialog] = useState<"publish" | "clear">();
  const [results, setResults] = useState(false);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const chooser = useRef<HTMLInputElement>(null);
  const running = useRef(false);
  // Preserve the account query client's session and permission recovery on individual failures.
  const transport = pluginAdminApi(api);
  const upload = useMutation({ mutationFn: transport.upload, gcTime: 0, retry: false, networkMode: "always" });
  const release = useMutation({ mutationFn: (args: Parameters<typeof transport.publishUpload>) => transport.publishUpload(...args),
    gcTime: 0, retry: false, networkMode: "always" });
  const { duplicate, selectable, valid, selected, canPublish } = uploadSelection(items);
  const count = items.length;
  const done = items.filter(item => item.result?.status === "published").length;
  const failed = items.filter(item => item.result?.status === "failed").length;
  const skipped = count - done - failed;
  const summary = t("plugins.publishedPlugins2", { done }) + (failed ? t("plugins.incomplete", { failed }) : "") + (skipped ? t("plugins.skipped", { skipped }) : "");

  function update(next: UploadItem) {
    setItems(previous => previous.map(item => item.key === next.key ? next : item));
  }

  async function run(task: () => Promise<void>) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try { await task(); }
    finally { running.current = false; setBusy(false); }
  }

  function add(files: File[], replace?: UploadItem, keepEdits = false) {
    if (!files.length || dialog) return;
    void run(async () => {
      const added = files.map(file => ({ key: newRequestId(), file, name: keepEdits && replace ? replace.name : "",
        notes: keepEdits && replace ? replace.notes : "", checked: false }));
      setItems(replace ? items.map(row => row === replace ? added[0] : row) : [...items, ...added]);
      await inspectPlugins(upload.mutateAsync, added, update);
      upload.reset();
    });
  }

  function publish(retry: boolean) {
    void run(async () => {
      setDialog(undefined);
      setResults(true);
      await publishPlugins((id, input) => release.mutateAsync([id, input]), items, update, retry);
      release.reset();
      onPublished();
    });
  }

  return <WorkDrawer open title={results ? t("plugins.publicationResults") : t("plugins.uploadPlugin")} size={760}
    className={results ? "plugin-upload plugin-upload-results" : "plugin-upload"} onClose={onClose}
    dirty={count > done} submitting={busy} navigationConfirming={!!dialog} keyboard={!dialog} mask={{ closable: !dialog && !busy }}
    footer={close => results ? <>
      {!busy && count > done && <Button onClick={() => { setItems(remainingUploads(items)); setResults(false); }}>{t("plugins.processRemainingPlugins")}</Button>}
      {!busy && items.some(retryableUpload) && <Button icon={<ReloadOutlined/>} onClick={() => publish(true)}>{t("plugins.retryFailures")}</Button>}
      <Button type="primary" disabled={busy} onClick={close}>{busy ? t("plugins.publishing") : t("plugins.backToPlugins2")}</Button>
    </> : <>
      <span className="plugin-upload-total">{t("common.selected")} {selected.length} {t("plugins.of")} {count} {t("plugins.itemCount")}</span>
      <Button disabled={busy} onClick={close}>{t("common.cancel")}</Button>
      <Button type="primary" disabled={busy || !canPublish} onClick={() => setDialog("publish")}>
        {busy ? t("plugins.checking2") : selected.length ? t("plugins.publishSelected", { value: selected.length }) : t("plugins.publishSelected2")}
      </Button>
    </>}>
    <div className="plugin-list-panel">
      {results ? <>
        <Alert showIcon role="status" type={busy ? "info" : failed ? "warning" : "success"} title={busy ? t("plugins.publishingOnePackageAtATime") : summary}
          description={!busy && (done ? t("plugins.releasesSavedGrantAccessAndList") : t("plugins.checkTheResultForEachPlugin"))}/>
        <div className="plugin-upload-list">{items.map(item => {
          const { result, preview } = item;
          return <article className="plugin-upload-line" key={item.key}>
            <div><strong>{item.name.trim() || item.file.name}</strong> {preview && "v" + preview.definition.packageVersion}
              <small className="ms-cell-note">{preview?.definition.packageName}</small>
              {result?.status === "published" && preview ? <Scope api={api} current={preview.current}/>
                : result?.status === "failed" ? <Typography.Text type="danger">{result.diagnostic ? <FailureText failure={result.diagnostic} summary={result.message}/> : result.message}
                  {result.recovery === "verify" && t("plugins.retryToVerifyTheOriginalReceipt")}
                  {result.recovery === "recheck" && t("plugins.continueWithProcessRemainingPlugins")}
                </Typography.Text>
                : !result && !busy && ((item.diagnostic ? <FailureText failure={item.diagnostic} summary={item.issue}/> : item.issue) || (duplicate(item) ? t("plugins.duplicateNameInBatch") : t("plugins.unselected")))}
            </div>
            {result?.status === "published" ? <Tag color="success">{t("common.published2")}</Tag>
              : result?.status === "failed" ? <Tag color="error">{result.recovery === "verify" ? t("plugins.unconfirmed") : t("plugins.publicationFailed")}</Tag>
              : <Tag>{busy ? result ? t("plugins.publishing2") : t("plugins.waiting") : t("common.skipped")}</Tag>}
          </article>;
        })}</div>
      </> : <>
        {!count && <Alert type="info" showIcon title={t("plugins.onlyUploadTrustedPlugins")} description={t("plugins.eachPackageIsCheckedForContent")}/>}
        <input hidden ref={chooser} type="file" multiple accept=".tgz" onChange={event => {
          add(Array.from(event.target.files ?? []));
          event.target.value = "";
        }}/>
        <div onDragOver={e => { e.preventDefault(); if (!busy) setDragging(true); }} onDragLeave={() => setDragging(false)}
          onDrop={e => { e.preventDefault(); setDragging(false); add(Array.from(e.dataTransfer.files)); }}>
          <Button type="dashed" block className="plugin-upload-drop" data-compact={!!count} data-dragging={dragging}
            disabled={busy} icon={<ArrowUpOutlined/>} onClick={() => chooser.current?.click()}>
            <span><strong>{count ? t("plugins.addMorePackages") : t("plugins.selectOrDropPluginPackages")}</strong>
              <small className="ms-cell-note">{t("plugins.multipleTgzFilesSupportedDefaultLimit")}</small></span>
          </Button>
        </div>
        {count > 0 && <>
          <div className="plugin-upload-line" role="status"><strong>{t("plugins.packageTotal", { count })}</strong>
            <Space wrap><Typography.Text type="success"><CheckOutlined/> {valid.length} {t("plugins.passed")}</Typography.Text>
              {busy ? t("plugins.checking2") : count > valid.length && <Typography.Text type="danger">{count - valid.length} {t("common.failed2")}</Typography.Text>}
            </Space>
          </div>
          <div className="plugin-upload-list">
            <div className="plugin-upload-line">
              <Checkbox checked={!!valid.length && selected.length === valid.length} indeterminate={!!selected.length && selected.length < valid.length}
                disabled={busy || !valid.length} onChange={e => setItems(items.map(item => selectable(item) ? { ...item, checked: e.target.checked } : item))}>
                {t("plugins.selectAllPassedPlugins")}
              </Checkbox>
              <Button type="link" disabled={busy} onClick={() => setDialog("clear")}>{t("plugins.clearList")}</Button>
            </div>
            {items.map(item => <UploadRow key={item.key} api={api} item={item} duplicate={duplicate(item)} busy={busy} update={update}
              remove={() => setItems(items.filter(row => row !== item))} replace={(file, keep) => add([file], item, keep)}/>)}
          </div>
        </>}
        <Alert type="info" showIcon title={t("plugins.firstReleasesStartDisabledWithNo2")}/>
      </>}
    </div>
    {dialog === "publish" && <PublishConfirmation selected={selected} skipped={count - selected.length}
      cancel={() => setDialog(undefined)} confirm={() => publish(false)}/>}
    {dialog === "clear" && <Modal open title={t("plugins.clearList2")} onCancel={() => setDialog(undefined)} cancelText={t("common.cancel")} okText={t("plugins.clear")}
      okButtonProps={{ danger: true }} onOk={() => { setItems([]); setDialog(undefined); }}>{t("plugins.selectedPackagesAndInputWillBe")}</Modal>}
  </WorkDrawer>;
}
