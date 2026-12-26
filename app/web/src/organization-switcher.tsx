import { useT } from "@mothership/ui/i18n";
import { Select } from "antd";
import { ApartmentOutlined, ThemeEmblem } from "@mothership/ui";
import { roleDisplayName, type Organization } from "@mothership/identity/web";

/** Shows accessible organization context without mixing platform and personal data filters. */
export function OrganizationSwitcher({ organizations, selected, loading, disabled, onChange }: {
  organizations: Organization[]; selected?: Organization;
  loading: boolean; disabled: boolean; onChange: (id: string) => Promise<void>;
}) {
  const t = useT();
  return <Select className="organization-selector" aria-label={t("console.switchOrganization")} placeholder={t("common.selectOrganization")} value={selected?.id}
    title={selected?.name} prefix={<ThemeEmblem kind="organization" fallback={<ApartmentOutlined/>}/>}
    variant="borderless" showSearch={{ optionFilterProp: "label" }}
    placement="bottomRight"
    // A centered mobile trigger can overflow on either side, so flipping alone cannot fit the popup.
    builtinPlacements={{ bottomRight: {
      points: ["tr", "br"], offset: [0, 4], overflow: { shiftX: true, adjustY: true, shiftY: true },
      htmlRegion: "visible", dynamicInset: true,
    } }}
    loading={loading} disabled={disabled} popupMatchSelectWidth={360} listHeight={320}
    styles={{ popup: { root: { maxWidth: "calc(100vw - 80px)" } } }} classNames={{ popup: { root: "organization-popup" } }}
    options={organizations.map(item => ({ value: item.id, label: item.name, disabled: !item.active }))}
    optionRender={option => {
      const organization = organizations.find(item => item.id === option.value)!;
      return <div className="organization-option"><span className="organization-avatar">{organization.name.slice(0, 1)}</span>
        <span className="organization-option-copy"><span>{organization.name}</span><small>{!organization.active ? t("console.disabledUnavailable")
          : roleDisplayName(organization.role, organization.roleName) ?? t("common.noMemberships")}</small></span></div>;
    }} popupRender={menu => <><div className="organization-popup-heading"><strong>{t("console.switchOrganization")}</strong>
      <span>{t("console.organizationCount", { count: organizations.filter(item => item.active).length })}</span></div>{menu}
      <div className="organization-popup-note">{t("console.workspacesAndResourcesBelongToEach")}</div></>}
    onChange={id => void onChange(id)}/>;
}
