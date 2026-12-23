import { requiredTextRules, translatedText, useIssue, useT } from "@mothership/ui/i18n";
import { FailureText, usePermissions, WorkDrawer } from "@mothership/ui";
import { Alert, Button, Checkbox, Descriptions, Form, Input, Modal, Space, Tag, Typography } from "antd";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { systemResourceKeyPattern, type OrganizationIds, type SystemResourceEntry } from "@mothership/publications/contracts";
import { OrganizationScope, type ResourcePageProps } from "@mothership/publications/web";
import type { AgentDefinition, AgentDraft, AgentPins } from "../contracts";
import { currentDependency, dependencyKinds, dependencyLabels, dependencyProblem, dependencyUpdates, findVersion,
  hasUnverifiedDependencies, selectedAgentPins, toAgentDraft,
  type AgentDependencyCatalog, type DependencyKind, type DependencyResource } from "./dependencies";
import { DependencyChanges, DependencyMeta, InstructionPreview } from "./presentation";

export type AgentEntry = SystemResourceEntry<AgentDraft, AgentDefinition>;
type Api = ResourcePageProps["api"];
type Fields = { key?: string; name: string; definition: AgentDraft };

function ResourceChoices({ api, kind, value = [], onChange, resources, grants, pins, previousPins }: {
  api: Api; kind: DependencyKind; value?: string[]; onChange?: (value: string[]) => void; resources?: DependencyResource[];
  grants: OrganizationIds; pins: Record<string, string>; previousPins?: Record<string, string>;
}) {
  const t = useT();
  const [search, setSearch] = useState("");
  const name = dependencyLabels[kind];
  const term = search.trim().toLocaleLowerCase();
  const remove = (id: string) => value.filter((item) => item !== id);
  const unresolved = [...new Set([...value, ...Object.keys(pins)])].filter((id) => !resources?.some((resource) => resource.id === id));
  const rows = (resources ?? []).flatMap((resource) => {
    const selected = value.includes(resource.id);
    const current = currentDependency(resource);
    const pinned = pins[resource.id];
    const version = pinned ? resource.versions.find(({ id }) => id === pinned) : current;
    const description = version?.definition?.description ?? version?.definition?.url ?? version?.definition?.command;
    if (term && ![resource.name, description].some((field) => field?.toLocaleLowerCase().includes(term))) return [];
    return [{ resource, selected, current, pinned, version, description }];
  });
  return <section className="agent-choice-section" aria-label={t("agents.selectMultiple", { name })}>
    <div className="agent-section-heading"><Typography.Text strong>{name} {t("agents.multiSelect")}</Typography.Text>
      <Typography.Text type="secondary">{t("common.selected")} {value.length} {t("agents.items")}</Typography.Text></div>
    <Input.Search aria-label={t("agents.searchAvailable", { name })} placeholder={t("agents.searchByNameOrDescription", { name })} allowClear
      value={search} onChange={(event) => setSearch(event.target.value)}/>
    <div className="agent-choice-list">
      {unresolved.map((id) => <Checkbox key={id} checked={value.includes(id)} className="agent-choice"
        classNames={{ label: "agent-choice-label" }}
        onChange={({ target }) => onChange?.(target.checked ? [...value, id] : remove(id))}>
        <span className="agent-choice-content"><span>
          <Typography.Text strong>{name} {t("agents.pinnedVersionUnavailable")}</Typography.Text>
          <Typography.Text type="secondary" className="agent-choice-meta">{pins[id] ?? id}</Typography.Text>
          {resources && <Typography.Text type="danger" className="agent-choice-meta">{t("agents.dependencyDeletedOrVersionMissingDeselect")}</Typography.Text>}
        </span><Tag color="error">{t("agents.versionUnavailable")}</Tag></span>
      </Checkbox>)}
      {rows.map(({ resource, selected, current, pinned, version, description }) => {
        const problem = version ? dependencyProblem(resource, version, grants) : pinned ? t("agents.pinnedVersionMissing")
          : resource.enabled ? t("common.unpublished") : t("common.disabled");
        const previousId = previousPins?.[resource.id];
        const previous = resource.versions.find(({ id }) => id === previousId);
        const updated = selected && previous && version && previous.id !== version.id;
        const versionLabel = kind === "knowledge" && version ? t("agents.linkCurrentContent") : updated ? `v${previous.number} → v${version.number}`
          : version ? `${selected ? t("agents.pinned") : ""}v${version.number}` : pinned ? t("agents.missingVersion") : t("common.unpublished");
        return <Checkbox key={resource.id} checked={selected} className="agent-choice"
          classNames={{ label: "agent-choice-label" }}
          disabled={!selected && !pinned && (!current || !!dependencyProblem(resource, current, []))}
          onChange={({ target }) => onChange?.(target.checked ? [...value, resource.id] : remove(resource.id))}>
          <span className="agent-choice-content">
            <span className="agent-choice-description">
              <Typography.Text strong>{resource.name}</Typography.Text>
              {description && <Typography.Text type="secondary" className="agent-choice-meta">{description}</Typography.Text>}
              <DependencyMeta api={api} kind={kind} resource={resource} version={version} grants={grants}/>
              {problem && <Typography.Text type="danger" className="agent-choice-meta">{problem}</Typography.Text>}
            </span>
            <Tag color={updated ? "success" : "default"}>{versionLabel}</Tag>
          </span>
        </Checkbox>;
      })}
      {rows.length === 0 && unresolved.length === 0 && <Typography.Text type="secondary">
        {resources ? term ? t("agents.noMatchingResources") : t("agents.noResourcesYet") : t("agents.resourceCatalogUnavailable")}
      </Typography.Text>}
    </div>
  </section>;
}

const emptyPins = (): AgentPins => ({ skills: {}, mcp: {}, knowledge: {}, extensionResources: {} });

/** Gets the candidate used by the editor and retains existing pins on re-selection. */
function editorFields(entry: AgentEntry | undefined, catalog: AgentDependencyCatalog): Fields {
  const current = entry?.versions.find(({ id }) => id === entry.currentVersionId);
  const published = current && toAgentDraft(current.definition, catalog);
  const draft = entry?.draft?.definition;
  const base = draft ?? published ?? { instructions: "", description: "", skills: [], mcp: [], knowledge: [], extensionResources: [] };
  const pins = emptyPins();
  for (const kind of dependencyKinds) pins[kind] = { ...published?.pins?.[kind], ...draft?.pins?.[kind] };
  return { key: entry?.key, name: entry?.draft?.name ?? current?.name ?? "", definition: { ...base, pins } };
}

function RevisionReview({ api, catalog, entry, onAccept }: {
  api: Api; catalog: AgentDependencyCatalog; entry: AgentEntry; onAccept: () => void;
}) {
  const t = useT();
  const candidate = editorFields(entry, catalog);
  const pins = selectedAgentPins(candidate.definition, candidate.definition.pins, catalog);
  const dependencies = dependencyKinds.flatMap((kind) => Object.values(pins[kind] ?? {}).map((id) => {
    const match = findVersion(catalog[kind] ?? [], id);
    return match ? `${dependencyLabels[kind]} · ${match.resource.name} · v${match.version.number}` : `${dependencyLabels[kind]} · ${id}`;
  }));
  return <Alert type="warning" showIcon className="ms-section-error" title={t("agents.reviewTheLatestChanges")}
    description={<Space orientation="vertical" size={12} className="ms-full-width">
      <Typography.Text>{t("agents.anotherAdministratorEditedThisAgentReview")}</Typography.Text>
      <Descriptions size="small" column={1} title={t("agents.serverRevision", { value: entry.draft ? t("common.draft") : t("common.publish2"), revision: entry.revision })} items={[
        { key: "name", label: t("common.name"), children: candidate.name },
        { key: "description", label: t("agents.description"), children: candidate.definition.description },
        { key: "instructions", label: t("agents.systemInstructions"), children: <pre className="agent-conflict-instructions">{candidate.definition.instructions}</pre> },
        { key: "dependencies", label: t("agents.pinnedDependencies"), children: dependencies.length > 0 ?
          <ul className="agent-change-list">{dependencies.map((dependency) => <li key={dependency}>{dependency}</li>)}</ul> : t("common.none") },
        { key: "organizations", label: t("common.access"), children: <OrganizationScope api={api} organizationIds={entry.organizationIds} userIds={entry.userIds}/> },
      ]}/>
      <Button onClick={onAccept}>{t("agents.reviewedKeepMyInput")}</Button>
    </Space>}/>;
}

/** Edits Agent instructions and previews explicit dependency upgrades before saving. */
export function AgentEditor({ api, path, entry, catalog, refreshDependencies, reloadCatalog, onClose, onSaved }: {
  api: Api; path: string; entry?: AgentEntry; catalog: AgentDependencyCatalog; refreshDependencies?: boolean;
  reloadCatalog: () => Promise<void>; onClose: () => void; onSaved: (entry: AgentEntry, check: boolean) => void | Promise<void>;
}) {
  const t = useT();
  const permissions = usePermissions();
  const [form] = Form.useForm<Fields>();
  const [confirm, confirmation] = Modal.useModal();
  const [initial] = useState(() => editorFields(entry, catalog));
  const [baseEntry, setBaseEntry] = useState(entry);
  const [reviewEntry, setReviewEntry] = useState<AgentEntry>();
  const [preview, setPreview] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [lifecycleError, setLifecycleError] = useIssue();
  const [navigationDirty, setNavigationDirty] = useState(false);
  const [closing, setClosing] = useState(false);
  const fields = Form.useWatch("definition", form) ?? initial.definition;
  const grants = baseEntry ? baseEntry.organizationIds : [];
  const baseline = baseEntry === entry ? initial : editorFields(baseEntry, catalog);
  const existing = baseline.definition.pins ?? emptyPins();
  const pins = { skills: { ...existing.skills }, mcp: { ...existing.mcp }, knowledge: { ...existing.knowledge },
    extensionResources: { ...existing.extensionResources } };
  const previousPins = { skills: { ...baseline.definition.previousPins?.skills }, mcp: { ...baseline.definition.previousPins?.mcp }, knowledge: { ...baseline.definition.previousPins?.knowledge },
    extensionResources: { ...baseline.definition.previousPins?.extensionResources } };
  const updating = refreshDependencies || !!baseline.definition.previousPins;
  for (const { kind, resourceId, versionId } of refreshDependencies ? dependencyUpdates(existing, catalog) : []) {
    const previous = existing[kind]?.[resourceId];
    if (previous !== undefined) previousPins[kind][resourceId] ??= previous;
    pins[kind][resourceId] = versionId;
  }
  const selected = selectedAgentPins(fields, pins, catalog);
  const unverified = hasUnverifiedDependencies(fields, catalog);
  const issues = dependencyKinds.flatMap((kind) => catalog[kind] ? (fields[kind] ?? []).flatMap((id) => {
    const resource = catalog[kind]?.find((item) => item.id === id);
    const version = resource?.versions.find((item) => item.id === selected[kind]?.[id]);
    const problem = resource && version ? dependencyProblem(resource, version, grants) : t("agents.pinnedVersionUnavailable");
    return problem ? [`${resource?.name ?? dependencyLabels[kind]} · ${problem}`] : [];
  }) : []);
  const save = useMutation({
    mutationFn: async ({ values, check }: { values: Fields; check: boolean }) => {
      const { name, key, definition } = values;
      const input = { description: definition.description, instructions: definition.instructions,
        skills: definition.skills ?? [], mcp: definition.mcp ?? [], knowledge: definition.knowledge ?? [],
        extensionResources: definition.extensionResources ?? [], pins: selectedAgentPins(definition, pins, catalog),
        ...(refreshDependencies && { refreshDependencies: true }) };
      const updated = baseEntry
        ? await api<AgentEntry>(`${path}/${baseEntry.id}/draft`, "PUT", { name, definition: input, revision: baseEntry.revision })
        : await api<AgentEntry>(path, "POST", { name, key, definition: input });
      await onSaved(updated, check);
    },
  });
  const pending = save.isPending || reloading;
  const conflict = !!baseEntry && !!save.error && "status" in save.error && save.error.status === 409;
  const blocked = pending || conflict || !!reviewEntry;
  async function submit(check = false) {
    if (blocked) return;
    setLifecycleError(undefined);
    let values: Fields;
    try { values = await form.validateFields(); }
    catch { return; }
    if (hasUnverifiedDependencies(values.definition, catalog)) {
      setLifecycleError("agents.dependencyCatalogUnavailableReloadToRetry");
      return;
    }
    save.mutate({ values, check });
  }
  function close() {
    if (pending || closing) return;
    if (!form.isFieldsTouched()) return onClose();
    setClosing(true);
    confirm.confirm({ title: translatedText("common.discardUnsavedChanges"), content: translatedText("agents.savedDraftsAreAvailableInVersions"),
      okText: translatedText("common.discardChanges"), cancelText: translatedText("common.keepEditing"), okButtonProps: { danger: true }, onOk: onClose, afterClose: () => setClosing(false) });
  }
  async function reload() {
    setReloading(true);
    setLifecycleError(undefined);
    try {
      if (conflict && baseEntry) {
        const latest = await api<AgentEntry>(`${path}/${baseEntry.id}`);
        if (latest.revision !== baseEntry.revision) {
          setReviewEntry(latest);
          return;
        }
      }
      await reloadCatalog();
      save.reset();
    } catch (error) {
      setLifecycleError(error instanceof Error ? error : "agents.couldNotLoadResourcesTryAgain");
    }
    finally { setReloading(false); }
  }
  function acceptRevision() {
    setBaseEntry(reviewEntry);
    setReviewEntry(undefined);
    save.reset();
  }
  return <WorkDrawer open dirty={false} navigationDirty={navigationDirty} navigationConfirming={closing} submitting={pending} className="agent-editor" title={baseEntry ? `${updating ? t("agents.updateDependencies") : t("agents.configureAgent")} · ${baseEntry.name}` : t("agents.createAgent")}
    size={820} onClose={close} closable={!pending}
    footer={<div className="agent-editor-footer">
      <Typography.Text type="secondary">{t("agents.allResourcesAreOptional")}</Typography.Text>
      <Space wrap>
        <Button disabled={pending} onClick={close}>{t("common.cancel")}</Button>
        <Button disabled={blocked} onClick={() => void submit()}>{updating ? t("agents.saveUpdatedDraft") : t("common.saveDraft")}</Button>
        {permissions["agent.publish"] && <Button type="primary" loading={save.isPending} disabled={blocked} onClick={() => void submit(true)}>{t("common.checkAndPublish")}</Button>}
      </Space>
    </div>}>
    {confirmation}
    {reviewEntry ? <RevisionReview api={api} entry={reviewEntry} catalog={catalog} onAccept={acceptRevision}/>
      : (save.error || lifecycleError) && <Alert type="error" showIcon title={lifecycleError ?? (save.error && <FailureText failure={save.error}/>)} className="ms-section-error"
        action={(conflict || unverified) && <Button size="small" loading={reloading} disabled={save.isPending}
          onClick={() => void reload()}>{conflict ? t("agents.checkResourcesAgain") : t("agents.reloadDependencies")}</Button>}/>}
    <Form<Fields> form={form} layout="vertical" initialValues={initial} onValuesChange={() => setNavigationDirty(true)} onFinish={() => void submit()} disabled={pending || !!reviewEntry}>
      <div className="agent-editor-fields">
        <Form.Item name="name" label={t("common.name")} rules={requiredTextRules(120)}>
          <Input placeholder={t("agents.eGEngineeringAssistant")}/>
        </Form.Item>
        <Form.Item name="key" label={t("common.resourceKey")} extra={t("common.permanentAfterCreation")} rules={entry ? undefined : [
          { required: true, pattern: new RegExp(systemResourceKeyPattern),
            message: translatedText("common.use164LowercaseLettersDigits") },
        ]}><Input readOnly={!!entry} placeholder={t("agents.eGEngineeringAssistant2")}/></Form.Item>
      </div>
      <Form.Item name={["definition", "description"]} label={t("agents.descriptionUseCases")} rules={requiredTextRules(600)}>
        <Input placeholder={t("agents.describeTheIntendedTasks")}/>
      </Form.Item>
      <Form.Item name={["definition", "instructions"]} label={t("agents.systemInstructions")} rules={requiredTextRules(32000)}
        extra={<Space wrap>{t("agents.writeInMarkdownAndPreviewIn")}
          <Button type="link" size="small" onClick={() => setPreview(!preview)}>{preview ? t("agents.hidePreview") : t("agents.previewInstructions")}</Button>
        </Space>}>
        <Input.TextArea rows={5}/>
      </Form.Item>
      {preview && <InstructionPreview instructions={fields.instructions}/>}
      <Alert type="info" title={t("agents.usesTheCurrentDshModelSelect")}/>
      {updating && <Alert type="info" title={t("agents.updatePreview")} description={<DependencyChanges previousPins={previousPins} pins={selected} catalog={catalog}/>}/>}
      {dependencyKinds.map((kind) => <Form.Item key={kind} name={["definition", kind]}
        rules={[{ type: "array", max: kind === "skills" ? 32 : 16, message: translatedText("agents.selectUpToItems", { value: kind === "skills" ? 32 : 16 }) }]}>
        <ResourceChoices api={api} kind={kind} resources={catalog[kind]} grants={grants} pins={pins[kind] ?? {}} previousPins={previousPins[kind]}/>
      </Form.Item>)}
      {issues.length > 0 && <Alert type="warning" title={t("agents.verifyPinnedDependenciesAndAccess")} description={<>
        <ul className="agent-change-list">{[...new Set(issues)].map((issue) => <li key={issue}>{issue}</li>)}</ul>
        <div>{t("agents.youCanPublishWithLimitedAccess")}</div>
      </>}/>}
      {unverified && <Alert type="warning" title={t("agents.cannotVerifyAccessWhileTheDependency")}/>}
      {!issues.length && !unverified && <Alert type="info" title={grants?.length === 0 && !baseEntry?.userIds?.length
        ? t("agents.noGrantsYetPublishNowAnd")
        : t("agents.publicationChecksOrganizationAndPersonalAccess")}/>}
    </Form>
  </WorkDrawer>;
}
