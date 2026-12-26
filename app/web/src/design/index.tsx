import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { App, Select } from "antd";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AppearanceSwitcher, LanguageSwitcher, PermissionContext, ThemeProvider, type Permissions } from "@mothership/ui";
import { startLanguageSync, useLanguage, useT } from "@mothership/ui/i18n";
import { ModelsPage } from "@mothership/models/web";
import { AgentsPage } from "@mothership/agents/web";
import { SkillsPage } from "@mothership/skills/web";
import { McpPage } from "@mothership/mcp/web";
import { illustrated, standard } from "./themes";
import { Controls, controlTags } from "./controls";
import { sampleApi, type ExampleState } from "./sample-api";
import "../style.css";
import "./style.css";

const samples = { illustrated, standard };
const pages = { models: ModelsPage, agents: AgentsPage, skills: SkillsPage, mcp: McpPage };
const permissions: Permissions = { "model.read": "all", "agent.read": "all", "skill.read": "all", "mcp.read": "all" };
const editors: Permissions = { ...permissions, "model.update": "all", "model.grant": "all", "model.enable": "all",
  "model.test": "all", "model.delete": "all", "agent.write": "all", "agent.grant": "all", "skill.grant": "all", "mcp.grant": "all" };

function Example({ page, state }: { page: keyof typeof pages; state: ExampleState }) {
  const [api] = useState(() => sampleApi(state));
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } }));
  useEffect(() => () => client.clear(), [client]);
  const Page = pages[page];
  return <QueryClientProvider client={client}><PermissionContext.Provider value={state === "restricted" ? permissions : editors}>
    <Page api={api}/>
  </PermissionContext.Provider></QueryClientProvider>;
}

function Handbook() {
  const t = useT();
  const { locale } = useLanguage();
  const [theme, setTheme] = useState<keyof typeof samples>("illustrated");
  const [page, setPage] = useState<keyof typeof pages | "controls">("models");
  const [state, setState] = useState<ExampleState>("ready");
  const [width, setWidth] = useState(0);
  const options = [
    { value: "models", label: t("common.models"), entry: "@mothership/models/web", tags: "ModelsPage ResourceBrowser ResourceInspector OrganizationGrantDrawer" },
    { value: "agents", label: t("common.agent"), entry: "@mothership/agents/web", tags: "AgentsPage ResourceIcon ResourceHistory" },
    { value: "skills", label: t("common.skills"), entry: "@mothership/skills/web", tags: "SkillsPage OrganizationGrantDrawer" },
    { value: "mcp", label: t("common.mcp"), entry: "@mothership/mcp/web", tags: "McpPage OrganizationGrantDrawer" },
    { value: "controls", label: t("common.labControls"), entry: "@mothership/ui", tags: `${controlTags} ${Object.keys(samples[theme].light).map(key => `--ms-${key}`).join(" ")} ${Object.keys(samples[theme].metrics).join(" ")}` },
  ];
  useEffect(() => {
    document.title = t("common.labTitle");
    const frame = window.frameElement as HTMLIFrameElement | null;
    if (frame?.classList.contains("lab-frame")) {
      frame.title = document.title;
      frame.style.width = width ? `${width}px` : "100%";
    }
  }, [width, locale, t]);
  return <ThemeProvider visualTheme={samples[theme]} locale={locale}><App><main className="lab">
    <header><strong>{t("common.labTitle")}</strong><LanguageSwitcher/><AppearanceSwitcher/></header>
    <section className="lab-tools">
      <Select aria-label={t("common.labSearch")} showSearch={{ filterOption: (term, option) =>
        `${option?.label} ${option?.entry} ${option?.tags}`.toLowerCase().includes(term.toLowerCase()) }} options={options} value={page} onChange={setPage}/>
      <Select aria-label={t("common.visualTheme")} options={[{ value: "illustrated", label: t("common.labIllustrated") }, { value: "standard", label: t("common.builtinForest") }]} value={theme} onChange={setTheme}/>
      <Select aria-label={t("common.status")} disabled={page === "controls"} value={state} onChange={setState}
        options={(["ready", "empty", "loading", "failure", "restricted", "long"] as const).map(value => ({ value, label: t(`common.lab_${value}`) }))}/>
      <Select aria-label={t("common.labWidth")} value={width} onChange={setWidth} options={[0, 320, 390, 768, 1280, 1440].map(value => ({ value, label: value ? t("common.labPixels", { width: value }) : t("common.labWidth") }))}/>
    </section>
    <p><code>{options.find(option => option.value === page)?.entry}</code> · {t("common.labLocal")}</p>
    {page === "controls" ? <Controls/> : <Example key={`${page}:${state}`} page={page} state={state}/>}
  </main></App></ThemeProvider>;
}

// A real viewport keeps media queries, focus trapping and body portals inside the same document.
if (import.meta.env.DEV) {
  const stop = startLanguageSync();
  import.meta.hot?.dispose(stop);
  createRoot(document.getElementById("root")!).render(window === window.top
    ? <iframe className="lab-frame" src="./design.html?preview"/> : <Handbook/>);
}
