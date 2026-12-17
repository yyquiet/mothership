import { GlobalOutlined } from "@ant-design/icons";
import { Button, Dropdown, Select } from "antd";
import { languages, selectLanguage, useLanguage, useT } from "./i18n";

/** Use each language’s own name so a visitor can switch without reading the active language. */
export function LanguageSwitcher({ className, variant = "select" }: { className?: string; variant?: "select" | "menu" }) {
  const t = useT();
  const language = useLanguage();
  if (variant === "menu") return <Dropdown trigger={["click"]} placement="bottomRight" menu={{
    items: languages.map(({ code, name }) => ({ key: code, label: name })),
    selectable: true, selectedKeys: [language.code], onClick: ({ key }) => selectLanguage(key),
  }}>
    <Button type="text" className={className} icon={<GlobalOutlined/>}
      aria-label={t("common.language")} title={language.name}>
      <span className="ms-language-label">{language.name}</span>
    </Button>
  </Dropdown>;
  return <Select className={className} aria-label={t("common.language")} value={language.code}
    onChange={selectLanguage} options={languages.map(({ code, name }) => ({ value: code, label: name }))}/>;
}
