import { useState } from "react";
import { App, Button, Card, Form, Input, Select, Space, Switch, Table, Typography } from "antd";
import { Brand, CalendarInput, FailureText, FileButton, PageHeader, ResourceIcon, StatusBadge,
  TableDateTime, WorkDrawer, useVisualTheme } from "@mothership/ui";
import { requiredTextRules, translatedText, useT } from "@mothership/ui/i18n";
import { WorkbenchCard } from "../workbench-card";

const recipes = [
  ["PageHeader", "labHeaderRule", '<PageHeader title={title} description={description} extra={canCreate && createButton} />'],
  ["ResourceBrowser · ResourceRowContent", "labListRule", '<ResourceRowContent identity={name} scope={scope} status={status} />'],
  ["ResourceInspector · ResourceSection · ResourceActions · ReadinessList", "labInspectorRule",
    '<ResourceInspector kind="model" title={model.name} status={status}>\n  <ResourceSection title={title}>\n    <ResourceActions primary={primary}>{actions}</ResourceActions>\n  </ResourceSection>\n</ResourceInspector>'],
  ["WorkDrawer", "labDrawerRule", '<WorkDrawer open={open} title={title} onClose={cancel} onSubmit={form.submit} submitting={saving}>{fields}</WorkDrawer>'],
  ["StatusBadge · FailureText", "labStatusRule", '<StatusBadge tone="error">{t("common.failed")}</StatusBadge>\n<FailureText failure={failure} />'],
  ["CalendarInput · TableDateTime", "labDateRule", '<CalendarInput value={date} onChange={setDate} />\n<TableDateTime value={row.createdAt} />'],
  ["FileButton", "labFileRule", '<FileButton id="import" label={label} accept=".json" onSelect={setFiles} />'],
  ["Brand · BrandMark · ThemeEmblem · ResourceIcon", "labBrandRule", '<Brand />\n<ResourceIcon kind="agent" />'],
] as const;
const radiusName = (role: string) => `--ms-${role}-radius`;
export const controlTags = [
  ...recipes.map(([names]) => names), ...["card", "control", "selection", "inset", "code"].map(radiusName),
  "WorkbenchCard Card Button Table --ms-toolbar-gap --ms-spacing --ms-control-height --ms-font-size --ms-heading-size --ms-font-mono .ms-mono .ms-tabular",
].join(" ");
const pairs = [["ink", "paper"], ["ink", "surface"], ["link", "surface"], ["on-brand", "brand"], ["accent", "forest"]];
const sample = { name: "Odyssey", status: 1 };

export function Controls() {
  const t = useT();
  const theme = useVisualTheme()!;
  const { modal } = App.useApp();
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState(sample);
  const [files, setFiles] = useState<File[]>([]);
  const [date, setDate] = useState("2026-12-23");
  const [form] = Form.useForm<typeof sample>();
  const edit = () => setOpen(true);
  return <div className="ms-page lab-controls">
    <PageHeader title={t("common.labControls")} description={t("common.labGuide")}
      extra={<Button type="primary" onClick={edit}>{t("common.edit")}</Button>}/>
    <div className="lab-pairs">{pairs.map(([text, background]) => <div key={text + background} style={{
      color: `var(--ms-${text})`, backgroundColor: `var(--ms-${background})` }}>{text} / {background}</div>)}</div>
    <Space wrap>{Object.entries(theme.metrics).map(([key, value]) => <Typography.Text code key={key}>{key} = {value}</Typography.Text>)}</Space>
    <div className="lab-specimens">
      <Card title={t("common.labGeometry")}>
        <code>{radiusName("card")}</code>
        <div className="ms-version">
          <code>{radiusName("inset")}</code>
          <pre>{radiusName("code")}</pre>
        </div>
        <div className="ms-toolbar">
          <Button onClick={edit}>{t("common.edit")}</Button>
          <code>{radiusName("control")}</code>
        </div>
      </Card>
      <Card title={t("common.labIdentity")}>
        <div className="lab-brand"><Brand/></div>
        <Space wrap>{(["model", "agent", "mcp", "skill", "user", "organization", "workspace"] as const).map(kind => <ResourceIcon key={kind} kind={kind} size={42}/>)}</Space>
        <p>{t("common.labBrandRule")}</p>
      </Card>
    </div>
    <Card title={t("common.labFeedback")}>
      <Space wrap>
        <Switch aria-label={t("common.enabled")} defaultChecked/>
        <Button disabled>{t("common.disabled")}</Button><Button loading>{t("common.save")}</Button>
        <Button className="lab-confirm" onClick={() => modal.confirm({ title: translatedText("common.confirm"), content: translatedText("common.labLocal") })}>{t("common.confirm")}</Button>
        <StatusBadge tone="success">{t("common.enabled")}</StatusBadge><StatusBadge tone="warning">{t("common.pendingDraft")}</StatusBadge>
        <StatusBadge tone="error">{t("common.failed")}</StatusBadge><StatusBadge tone="info">{t("common.processing")}</StatusBadge>
        <StatusBadge tone="neutral">{t("common.notStarted")}</StatusBadge>
      </Space>
      <div className="lab-error"><FailureText failure={{ code: "INTERNAL_ERROR" }}/></div>
      <div className="ms-toolbar">
        <label htmlFor="lab-date">{t("common.labDate")}</label>
        <div><CalendarInput id="lab-date" value={date} onChange={setDate}/></div>
        <FileButton id="lab-file" label={t("common.labFile")} accept=".json" onSelect={setFiles}/>
        {files[0]?.name}
      </div>
    </Card>
    <Table rowKey="name" pagination={false} dataSource={[saved]} scroll={{ x: 410 }}
      columns={[{ title: t("common.name"), dataIndex: "name" },
        { title: t("common.status"), render: () => saved.status ? t("common.enabled") : t("common.disabled") },
        { title: t("common.labDate"), render: () => <TableDateTime value="2026-12-23T09:30:00Z"/> },
        { title: t("common.labActions"), fixed: "right", width: 84, render: () => <Button type="link" onClick={edit}>{t("common.edit")}</Button> }]}/>
    <section className="lab-recipes">
      <h3>{t("common.labUsage")}</h3>
      {recipes.map(([names, rule, code]) => <details key={names}>
        <summary><code>{names}</code></summary>
        <p>{t(`common.${rule}`)}</p>
        <pre>{code}</pre>
      </details>)}
    </section>
    <WorkbenchCard source="cloud" name="Odyssey" status={{ label: t("common.enabled"), tone: "success", detail: t("common.labLocal") }}/>
    <WorkDrawer open={open} title={t("common.edit")} destroyOnHidden onClose={() => setOpen(false)} onSubmit={form.submit}>
      <Form form={form} layout="vertical" initialValues={saved} clearOnDestroy onFinish={value => { setSaved(value); setOpen(false); }}>
        <Form.Item name="name" label={t("common.name")} rules={requiredTextRules()}><Input/></Form.Item>
        <Form.Item name="status" label={t("common.status")}><Select options={[{ value: 1, label: t("common.enabled") }, { value: 0, label: t("common.disabled") }]}/></Form.Item>
      </Form>
    </WorkDrawer>
  </div>;
}
