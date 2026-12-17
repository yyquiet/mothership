import { translate, type MessageKey, useIssue, useT } from "@mothership/ui/i18n";
import { FailureText, WorkDrawer } from "@mothership/ui";
import { Alert, Button, Checkbox, Collapse, Empty, Space, Table, Tag, Typography } from "antd";
import { useMutation } from "@tanstack/react-query";
import { useRef, useState, type DragEvent } from "react";
import type { ResourcePageProps } from "@mothership/publications/web";
import { skillArtifactName, type SkillImportResult, type SkillInspection } from "../contracts";
import { byteSize } from "./files";
import { readSkillDrop, selectedSkillFiles, type SkillUploadFile } from "./upload-files";

type Props = {
  api: ResourcePageProps["api"];
  path: string;
  target?: { id: string; name: string; key: string };
  onClose: () => void;
  onUseBatch: () => void;
  onImported: () => void | Promise<void>;
  onOpen: (resourceId: string, draft: boolean) => void;
};

type Package = SkillInspection["packages"][number];
type InspectionRow = { key: string; name: string } & ({ item: Package } | SkillInspection["failures"][number]);
type ResultRow = { name: string; requestId?: string; result: SkillImportResult };

function Diff({ diff }: { diff: Package["diff"] }) {
  const t = useT();
  return <ul className="skill-diff">
    {([
      [t("common.added"), "success", diff.added], [t("common.edit2"), "warning", diff.changed], [t("common.delete"), "error", diff.removed],
    ] as const).flatMap(([label, color, paths]) => paths.map((path) => <li key={path}><Tag color={color}>{label}</Tag><code>{path}</code></li>))}
  </ul>;
}

const resultsText = {
  get created() { return translate("skills.draftCreated"); },
  get updated() { return translate("skills.draftReplaced"); },
  get unchanged() { return translate("skills.identicalContent"); },
  get failed() { return translate("skills.importFailed"); }
} as const;

/** Inspects complete folders or ZIPs and imports only explicitly selected packages as drafts. */
export function SkillUploadDrawer({ api, path, target, onClose, onUseBatch, onImported, onOpen }: Props) {
  const t = useT();
  const directory = useRef<HTMLInputElement>(null);
  const archive = useRef<HTMLInputElement>(null);
  const [selection, setSelection] = useState<string[]>([]);
  const [source, setSource] = useState<SkillUploadFile[]>([]);
  const [preview, setPreview] = useState<SkillInspection>();
  const [results, setResults] = useState<ResultRow[]>([]);
  const [showResults, setShowResults] = useState(false);
  const [reading, setReading] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [readError, setReadError] = useIssue();
  const [retryNames, setRetryNames] = useState<string[]>();
  const inspect = useMutation({
    mutationFn: async ({ files }: { files: SkillUploadFile[]; names?: string[] }) => {
      const data = new FormData();
      data.append("paths", JSON.stringify(files.map(({ path }) => path)));
      for (const { file } of files) data.append("files", file);
      const query = target ? "?" + new URLSearchParams({ target: target.id }) : "";
      return api.receipt<SkillInspection>(path + "/inspect" + query, "POST", data);
    },
    onSuccess: ({ data: record }, { names }) => {
      const packages = record.packages.filter(({ name }) => !names || names.includes(name));
      if (names) setResults((previous) => previous.map((row) => {
        const item = packages.find(({ name }) => name === row.name);
        return row.result.status === "failed" && item?.unchanged && item.existing
          ? { name: row.name, result: { status: "unchanged", id: item.id, resourceId: item.existing.id } }
          : row;
      }));
      setSelection(packages.filter(({ unchanged }) => !unchanged).map(({ id }) => id));
      setPreview({ ...record, packages, failures: record.failures.filter(({ name }) => !names || names.includes(name)) });
      setShowResults(!!names && names.every((name) => packages.some((item) => item.name === name && item.unchanged)));
      save.reset();
    },
  });
  const save = useMutation({
    mutationFn: ({ uploadId, ids }: { uploadId: string; ids: string[] }) =>
      api.receipt<{ results: SkillImportResult[] }>(`${path}/import`, "POST", { uploadId, selections: ids.map((id) => ({ id })) }),
    onSuccess: async ({ data: { results: response }, requestId }) => {
      const found = new Map(preview?.packages.map(({ id, name }) => [id, name]));
      setResults((previous) => {
        const merged = new Map(previous.map((row) => [row.name, row]));
        for (const result of response) {
          const name = found.get(result.id);
          if (name) merged.set(name, { name, result, requestId });
        }
        return [...merged.values()];
      });
      setShowResults(true);
      if (response.some(({ status }) => status === "created" || status === "updated")) await onImported();
    },
  });
  const busy = reading || inspect.isPending || save.isPending;
  const failed = results.filter(({ result }) => result.status === "failed");
  const successful = results.filter(({ result }) => result.status !== "failed");
  const firstDraft = results.find(({ result }) => result.status === "created" || result.status === "updated");
  const mustReinspect = save.isError || failed.some(({ result }) => result.status === "failed" && result.reinspectionRequired);
  const canInspect = source.length > 0;
  const failure = inspect.error ?? save.error;
  const error = readError ?? (failure && <FailureText failure={failure}/>);
  const batchSuggested = inspect.error && "code" in inspect.error &&
    (inspect.error.code === "SKILL_OVERRIDE_INVALID_LAYOUT" || inspect.error.code === "SKILL_OVERRIDE_NAME_MISMATCH");
  const rows: InspectionRow[] = [
    ...(preview?.packages.map((item) => ({ key: item.id, name: item.name, item })) ?? []),
    ...(preview?.failures.map((failure, index) => ({ key: `invalid:${index}`, ...failure })) ?? []),
  ];

  function choose(files: SkillUploadFile[], message?: MessageKey) {
    setRetryNames(undefined);
    setPreview(undefined);
    setResults([]);
    setShowResults(false);
    setSource(files);
    setReadError(message);
    inspect.reset();
    save.reset();
  }
  async function drop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragging(false);
    if (busy) return;
    setReading(true);
    setReadError(undefined);
    try {
      const files = await readSkillDrop(Array.from(event.dataTransfer.items), Array.from(event.dataTransfer.files));
      choose(files, files.length ? undefined : "skills.noFilesFoundSelectAFull");
    }
    catch { setReadError("skills.couldNotReadDroppedFolderUse"); }
    finally { setReading(false); }
  }
  function retry() {
    if (!preview || !failed.length) return;
    const names = failed.map(({ name }) => name);
    setRetryNames(names);
    if (mustReinspect) inspect.mutate({ files: source, names });
    else save.mutate({ uploadId: preview.uploadId, ids: failed.map(({ result }) => result.id) });
  }
  function openResult(result: SkillImportResult) {
    if (result.status === "failed") return;
    onOpen(result.resourceId, result.status !== "unchanged");
  }

  return <WorkDrawer open submitting={busy} dirty={source.length > 0 && !showResults} title={target ? t("skills.replacePackage") + target.name : t("skills.uploadOneOrMoreSkills")}
    size={900} onClose={onClose} footer={(close) => [
      <Button key="close" disabled={busy} onClick={close}>{showResults ? t("common.done") : t("common.cancel")}</Button>,
      ...(!showResults && preview ? [
        <Button key="import" type="primary" disabled={!selection.length || inspect.isPending} loading={save.isPending}
          onClick={() => save.mutate({ uploadId: preview.uploadId, ids: selection })}>{t("skills.importDrafts", { count: selection.length })}</Button>,
      ] : !showResults && canInspect ? [
        <Button key="inspect" type="primary" disabled={reading} loading={inspect.isPending} onClick={() => inspect.mutate({ files: source })}>{t("skills.uploadAndCheck")}</Button>,
      ] : []),
      ...(showResults && failed.length ? [<Button key="retry" disabled={reading} loading={inspect.isPending || save.isPending}
        onClick={retry}>{mustReinspect ? t("skills.recheckFailedOnly") : t("common.retryFailedItemsOnly")}</Button>] : []),
      ...(showResults && firstDraft ? [<Button key="open" type="primary" disabled={busy}
        onClick={() => openResult(firstDraft.result)}>{t("skills.viewImportedDrafts")}</Button>] : []),
    ]}>
    <Space orientation="vertical" className="ms-full-width" size={16}>
      <input hidden type="file" ref={(node) => { directory.current = node; node?.setAttribute("webkitdirectory", ""); }}
        onChange={(event) => { const files = selectedSkillFiles(Array.from(event.target.files ?? [])); if (files.length) choose(files); event.target.value = ""; }}/>
      <input hidden type="file" ref={archive} accept=".zip,application/zip"
        onChange={(event) => { const files = selectedSkillFiles(Array.from(event.target.files ?? [])); if (files.length) choose(files); event.target.value = ""; }}/>
      {!preview && !showResults && <div className="skill-dropzone" data-dragging={dragging} aria-label={t("skills.dropSkillFoldersOrZips")}
        onDragOver={(event) => { event.preventDefault(); if (!busy) setDragging(true); }}
        onDragLeave={(event) => { if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setDragging(false); }}
        onDrop={(event) => { void drop(event); }}>
        <span className="skill-drop-mark" aria-hidden="true"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
          <path d="M12 16V4m-5 5 5-5 5 5M4 15v5h16v-5" strokeLinecap="round" strokeLinejoin="round"/></svg></span>
        <Typography.Text strong>{t("skills.dragSkillFoldersOrZipsHere")}</Typography.Text>
        <Typography.Text type="secondary">{target ? t("skills.onlyOneCompletePackageNamedIs", { value: skillArtifactName(target.key, target.id) }) : t("skills.selectASkillOrAParent")} {t("skills.eachPackageRequiresSkillMdAt")}</Typography.Text>
        <Space wrap>
          <Button disabled={busy} onClick={() => directory.current?.click()}>{t("skills.chooseFolder")}</Button>
          <Button disabled={busy} onClick={() => archive.current?.click()}>{t("skills.chooseZip")}</Button>
        </Space>
        {canInspect && <Typography.Text className="skill-break">{source[0]!.path.split("/")[0]} · {source.length} {t("common.files")} {byteSize(source.reduce((sum, { file }) => sum + file.size, 0))}</Typography.Text>}
      </div>}
      {!preview && !showResults && <Collapse ghost items={[{ key: "limits", label: t("skills.viewUploadFormatsAndLimits"), children: <Typography.Text type="secondary">
        {t("skills.upTo50SkillsAnd200")}
      </Typography.Text> }]}/>}
      {error && <Alert type="error" showIcon title={error} action={target && batchSuggested ? <Button size="small" onClick={onUseBatch}>{t("skills.goToBulkUpload")}</Button> : undefined}/>}
      {showResults && <>
        <div className="skill-section-heading"><Typography.Title level={5}>{t("skills.importResults")}</Typography.Title><Typography.Text type="secondary">{successful.length} {t("skills.succeeded")} {failed.length} {t("common.failed2")}</Typography.Text></div>
        <Table<ResultRow> rowKey="name" size="small" pagination={false} dataSource={results} scroll={{ x: 550 }} columns={[
          { title: t("skills.skillKey"), dataIndex: "name", width: 165 },
          { title: t("skills.result"), width: 130, render: (_, { result }) => <Tag color={result.status === "failed" ? "error" : result.status === "unchanged" ? "default" : "success"}>{resultsText[result.status]}</Tag> },
          { title: t("common.notes"), render: (_, { result, requestId }) => result.status === "failed" ? <div className="skill-break"><FailureText failure={{ code: result.code, message: result.error, details: result.details, requestId }}/>{result.reinspectionRequired && t("skills.reviewTheNewDiffAfterRechecking")}</div> :
            <span>{result.status === "created" ? t("skills.newResourcesStartUnpublishedWithNo") : result.status === "updated" ? t("skills.currentReleaseAndGrantsRetained") : t("skills.noNewDraftsWritten")} <Button type="link" size="small" onClick={() => openResult(result)}>{result.status === "unchanged" ? t("skills.viewResource") : t("common.viewDraft")}</Button></span> },
        ]}/>
      </>}
      {preview && !showResults && <>
        <div className="skill-section-heading"><Typography.Title level={5}>{retryNames ? t("skills.recheckFailures") : t("skills.inspectionResults")}</Typography.Title>
          <Space wrap><Typography.Text type="secondary">{t("common.selected")} {selection.length} {t("skills.skillsReadyToImport")}</Typography.Text>
            <Button size="small" disabled={busy} onClick={() => choose([])}>{t("skills.reselect")}</Button></Space></div>
        {retryNames && <Alert type="info" showIcon title={t("skills.keptSuccessfulItemsShowingNewResults", { count: successful.length })}/>}
        {preview.packages.some(({ existing, unchanged }) => existing && !unchanged) &&
          <Alert type="warning" showIcon title={t("skills.replacementOverwritesTheEntireDraftPackage")} description={t("skills.filesMissingFromTheNewPackage")}/>}
        <Table<InspectionRow> rowKey="key" size="small" pagination={false} dataSource={rows} scroll={{ x: 760 }}
          locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t("skills.noSkillsToImport")}/> }} columns={[
            { title: t("skills.import"), width: 70, render: (_, row) => <Checkbox aria-label={t("skills.import2", { name: row.name })} disabled={busy || !("item" in row) || row.item.unchanged}
              checked={selection.includes(row.key)} onChange={(event) => setSelection((chosen) => event.target.checked ? [...chosen, row.key] : chosen.filter((id) => id !== row.key))}/> },
            { title: t("common.nameAndKey"), width: 145, render: (_, { name }) => <Typography.Text strong className="skill-break">{name}</Typography.Text> },
            { title: t("common.file"), width: 105, render: (_, row) => "item" in row ? t("skills.itemSummary", { count: row.item.manifest.files.length, value2: byteSize(row.item.manifest.totalBytes) }) : "—" },
            { title: t("skills.action"), width: 147, render: (_, row) => "item" in row ? <>
              <Tag color={row.item.unchanged ? "default" : row.item.existing ? "warning" : "success"}>{row.item.unchanged ? t("skills.identicalContent") : row.item.existing ? t("skills.replaceExistingDraft") : t("skills.newResource")}</Tag>
              {!row.item.unchanged && <small className="ms-cell-note">{row.item.existing?.hasDraft ? t("skills.replacesPendingContent") : row.item.existing ? t("skills.writeNewDraft") : t("skills.noGrantsByDefault")}</small>}
            </> : t("skills.skipImport") },
            { title: t("skills.validationFileChanges"), render: (_, row) => "item" in row ? <>
              <Tag color="success">{t("skills.validated")}</Tag>
              {!row.item.unchanged && <Collapse className="skill-diff-panel" ghost items={[{ key: row.key,
                label: t("skills.addedModifiedDeleted", { value: row.item.diff.added.length, value2: row.item.diff.changed.length, value3: row.item.diff.removed.length }), children: <Diff diff={row.item.diff}/> }]}
                defaultActiveKey={rows.length === 1 && !!row.item.existing ? [row.key] : []}/>}
            </> : <><Tag color="error">{t("skills.validationFailed")}</Tag><div className="skill-break"><FailureText failure={{ code: row.code, message: row.error, details: row.details, requestId: inspect.data?.requestId }}/></div><small className="ms-cell-note">{t("skills.fixTheSourceFilesAndUpload")}</small></> },
          ]}/>
        {save.isError && <Button disabled={busy} onClick={() => inspect.mutate({ files: source, names: retryNames })}>{t("skills.recheckChanges")}</Button>}
      </>}
    </Space>
  </WorkDrawer>;
}
