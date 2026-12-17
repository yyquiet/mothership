import { expect, test } from "bun:test";
import { currentLanguage, selectLanguage } from "@mothership/ui/i18n";
import { roleDisplayName, roleOptions } from "../user-management-types";

test("only default role names follow the locale, while form values remain stable", () => {
  const initial = currentLanguage();
  const roles = [
    { key: "platform_admin", name: "系统管理员" },
    { key: "admin", name: "组织管理员" },
    { key: "member", name: "普通成员" },
    { key: "admin", name: "团队负责人" },
    { key: "reviewer", name: "组织管理员" },
  ];
  try {
    selectLanguage("en-US");
    expect(roleOptions(roles)).toEqual([
      { value: "platform_admin", label: "System Administrator" },
      { value: "admin", label: "Organization Administrator" },
      { value: "member", label: "Regular Member" },
      { value: "admin", label: "团队负责人" },
      { value: "reviewer", label: "组织管理员" },
    ]);
    expect(roleDisplayName(null, null)).toBeNull();
    expect(roleDisplayName("retired", null)).toBe("retired");
    selectLanguage("zh-CN");
    expect(roleOptions(roles).map(option => option.label)).toEqual(roles.map(role => role.name));
  } finally {
    selectLanguage(initial);
  }
});
