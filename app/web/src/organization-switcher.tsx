import { Select } from "antd";
import { ApartmentOutlined } from "@mothership/ui";
import type { Organization } from "@mothership/identity/web";

/** Shows accessible organization context without mixing platform and personal data filters. */
export function OrganizationSwitcher({ organizations, selected, platformAdmin, working, loading, disabled, onChange }: {
  organizations: Organization[]; selected?: Organization; platformAdmin: boolean; working: boolean;
  loading: boolean; disabled: boolean; onChange: (id: string) => Promise<void>;
}) {
  // Reserve the header icon gutters so either horizontal popup alignment fits a phone.
  return <Select className="organization-selector" aria-label="切换组织" placeholder="选择组织" value={selected?.id}
    title={selected?.name} prefix={<ApartmentOutlined/>} showSearch={{ optionFilterProp: "label" }}
    loading={loading} disabled={disabled} popupMatchSelectWidth={360} listHeight={320}
    styles={{ popup: { root: { maxWidth: "calc(100vw - 80px)" } } }} classNames={{ popup: { root: "organization-popup" } }}
    options={organizations.map(item => ({ value: item.id, label: item.name, disabled: !item.active }))}
    optionRender={option => {
      const organization = organizations.find(item => item.id === option.value)!;
      return <div className="organization-option"><span className="organization-avatar">{organization.name.slice(0, 1)}</span>
        <span className="organization-option-copy"><span>{organization.name}</span><small>{!organization.active ? "已停用 · 暂不可进入"
          : platformAdmin && !working ? "系统管理员可管理" : organization.role === "admin" ? "组织管理员" : "成员"}</small></span></div>;
    }} popupRender={menu => <><div className="organization-popup-heading"><strong>切换组织</strong>
      <span>{organizations.filter(item => item.active).length} 个可用组织</span></div>{menu}
      <div className="organization-popup-note">工作台与企业资源按组织分别使用，个人额度跨组织共享。</div></>}
    onChange={id => void onChange(id)}/>;
}
