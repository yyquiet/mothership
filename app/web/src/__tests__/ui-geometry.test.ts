import { expect, test } from "bun:test";
import { checkGeometry, checkUiConventions } from "../../../../scripts/check-ui-geometry";

test("console geometry points to the offending line across shell, shared UI and business surfaces", () => {
  const path = "packages/example/web/styles.css";
  const css = "/* border-radius: 7px; */\n.item { border-radius:\n  11px; border-top-left-radius: 3px; border-radius: 0 0 12px 12px; }";
  expect(checkGeometry(path, css).map(message => message.split(":")[1])).toEqual(["2", "3", "3"]);
  for (const surface of ["app/web/src/style.css", "packages/ui/src/styles.css"]) {
    expect(checkGeometry(surface, ".item { border-radius: var(--ms-card-radius, 16px); }")).toHaveLength(1);
  }
  for (const radius of ["0", "0px", "0 0 0 0", "50%", "1em", "inherit", "var(--ms-inset-radius)"])
    expect(checkGeometry(path, `.item { border-radius: ${radius}; }`)).toEqual([]);
  const component = "packages/example/web/index.tsx";
  expect(checkGeometry(component, 'style={{ borderRadius: 11, borderTopLeftRadius: "4px", borderStartStartRadius: "0 0 8px 8px" }}')).toHaveLength(3);
  expect(checkGeometry(component, 'style={{ borderRadius: 0, borderStartEndRadius: "var(--ms-control-radius)" }}')).toEqual([]);
  expect(checkGeometry(component, 'style={{ borderRadius: theme.metrics.cardRadius }}')).toEqual([]);
});

test("UI guardrails catch raw antd Drawer, static validation messages and feature drop shadows", () => {
  const page = "packages/example/web/index.tsx";
  expect(checkUiConventions(page, 'import { Button, Drawer } from "antd";')).toHaveLength(1);
  expect(checkUiConventions(page, 'import { type DrawerProps, Button } from "antd";')).toEqual([]);
  expect(checkUiConventions("app/web/src/console.tsx", 'import { Drawer } from "antd";')).toEqual([]);
  expect(checkUiConventions(page, 'rules={[{ required: true, message: t("common.required") }]}')).toHaveLength(1);
  expect(checkUiConventions(page, 'rules={[{ required: true, message: translate("common.required") }]}')).toHaveLength(1);
  expect(checkUiConventions(page, 'rules={[{ required: true, message: translatedText("common.required") }]}')).toEqual([]);
  expect(checkUiConventions(page, 'style={{ boxShadow: "0 4px 12px var(--ms-border)" }}')).toHaveLength(1);

  const css = "packages/example/web/styles.css";
  expect(checkUiConventions(css, ".card { box-shadow: 0 4px 12px color-mix(in srgb, var(--ms-forest) 8%, transparent); }")).toHaveLength(1);
  expect(checkUiConventions(css, ".ring { box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--ms-link) 40%, transparent); }")).toEqual([]);
  expect(checkUiConventions(css, ".flat { box-shadow: none; }")).toEqual([]);
  expect(checkUiConventions("packages/identity/web/login.css", ".orbit { box-shadow: 0 5px 20px var(--ms-forest); }")).toEqual([]);

  // Windows path normalization, comments, strings with /* */, default+named antd imports, and inset/none TSX shadows.
  expect(checkGeometry("packages\\example\\web\\styles.css", ".item { border-radius: 12px; }")).toHaveLength(1);
  expect(checkUiConventions("packages\\example\\web\\index.tsx", 'import antd, { Drawer } from "antd";')).toHaveLength(1);
  expect(checkGeometry(page, "// borderRadius: 12\nexport const x = 1;")).toEqual([]);
  expect(checkUiConventions(page, 'const a = "app/*"; import { Drawer } from "antd"; const b = "*/end";')).toHaveLength(1);
  expect(checkUiConventions(page, 'style={{ boxShadow: "none" }}')).toEqual([]);
  expect(checkUiConventions(page, 'style={{ boxShadow: "inset 0 0 0 1px var(--ms-link)" }}')).toEqual([]);
  expect(checkGeometry(page, 'style={{ borderRadius: "12px" as const, borderTopLeftRadius: `6px` }}')).toHaveLength(2);
  expect(checkGeometry(page, "export const broken = (")).toHaveLength(1);
});
