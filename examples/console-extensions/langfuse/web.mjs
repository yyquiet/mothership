/** Use the shell's React and components. No external requests or SDK runtime are needed. */
export function register({ React, ui, api }) {
  const h = React.createElement;
  const { Button, Input, Card, Space, Alert } = ui;
  function Status({ editable }) {
    const [status, setStatus] = React.useState();
    const [project, setProject] = React.useState("");
    const [secretKey, setKey] = React.useState("");
    const [error, setError] = React.useState("");
    const [saving, setSaving] = React.useState(false);
    async function refresh() {
      const next = await api.call("status");
      setStatus(next);
      setProject(next.project);
    }
    React.useEffect(() => { refresh().catch(e => setError(e.message)); }, []);
    async function save() {
      setSaving(true);
      setError("");
      try {
        await api.call("settings", { revision: status.revision, project, secretKey });
        setKey("");
        await refresh();
      } catch (e) { setError(e.message); }
      finally { setSaving(false); }
    }
    return h(Card, { title: "Langfuse" }, h(Space, { orientation: "vertical", size: 16 },
      h(Alert, { type: "info", title: "平台观测配置示例，尚未接入数据采集。" }),
      error && h(Alert, { type: "error", title: error }),
      status && h("span", null, (status.project || "未设置项目") + (status.configured ? " · 密钥已配置" : " · 未配置密钥")),
      editable && h(Input, { "aria-label": "项目", placeholder: "项目", value: project, onChange: e => setProject(e.target.value) }),
      editable && h(Input, { "aria-label": "密钥", type: "password", autoComplete: "new-password", placeholder: "新密钥，留空保留", value: secretKey, onChange: e => setKey(e.target.value) }),
      editable && h(Button, { type: "primary", loading: saving, disabled: !status || !project.trim(), onClick: save }, "保存配置")));
  }
  return { pages: { settings: () => h(Status, { editable: api.canCall("settings") }) },
    slots: { observability: () => h(Status, { editable: false }) } };
}
