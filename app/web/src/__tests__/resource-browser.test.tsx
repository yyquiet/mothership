import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ReadinessList, ResourceActions, ResourceBrowser, ResourceIcon, ResourceInspector, ResourceRowContent, ResourceSection,
  SceneIllustration, StatusBadge } from "@mothership/ui";
import { safeThemeImageUrl } from "@mothership/ui/theme";

describe("resource browser primitives", () => {
  test("the host renders one list and the selected profile without an external theme", () => {
    const html = renderToStaticMarkup(
      <ResourceBrowser items={[{ id: "first" }, { id: "second" }]} kind="model" label="Models"
        renderItem={item => <span>{item.id}</span>}
        renderInspector={item => <p>Selected {item.id}</p>}/>,
    );
    expect(html).toContain("Selected first");
    expect(html).not.toContain("Selected second");
    expect(html.match(/class="ms-resource-row-button"/g)).toHaveLength(2);
    expect(html).not.toContain("<table");
  });

  test("keeps statuses textual and fallback drawings decorative", () => {
    expect(renderToStaticMarkup(<StatusBadge tone="warning">Pending</StatusBadge>)).toContain('data-tone="warning">Pending</span>');
    const html = renderToStaticMarkup(<ResourceIcon kind="agent" />);
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain("<svg");
    expect(html).not.toContain("<img");
    expect(renderToStaticMarkup(<SceneIllustration />)).toBe("");
  });

  test("keeps business actions and their disabled state in the standard inspector", () => {
    const html = renderToStaticMarkup(
      <ResourceInspector
        kind="model"
        title="Model One"
        subtitle="upstream-model"
        status={<StatusBadge tone="neutral">Draft</StatusBadge>}
      >
        <button type="button" disabled>Full details</button>
        <p>Business summary</p>
      </ResourceInspector>,
    );
    expect(html).toMatch(/aria-labelledby="([^"]+)".*id="\1" role="heading" aria-level="3">Model One/);
    expect(html).toContain("upstream-model");
    expect(html).toContain('<button type="button" disabled="">Full details</button>');
    expect(html).toContain("Business summary");
  });

  test("renders the toolbar once above the empty state", () => {
    const html = renderToStaticMarkup(<ResourceBrowser items={[]} kind="model" label="Models"
      toolbar={<input aria-label="Search models" defaultValue="retained"/>}
      emptyText={<p>Structured empty content</p>}
      renderItem={() => null} renderInspector={() => null}/>);
    expect(html.match(/aria-label="Search models"/g)).toHaveLength(1);
    expect(html).toContain('value="retained"');
    expect(html.indexOf('class="ms-resource-toolbar"')).toBeLessThan(html.indexOf("Structured empty content"));
    expect(html).toContain("Structured empty content");
  });

  test("keeps all row slots available in the standard layout", () => {
    const html = renderToStaticMarkup(<ResourceRowContent identity={<strong>Model One</strong>} scope="Organization" status="Ready"/>);
    expect(html).toContain('class="ms-resource-row-identity"><strong>Model One</strong>');
    expect(html).toContain('class="ms-resource-row-scope">Organization');
    expect(html).toContain('class="ms-resource-row-status">Ready');
  });

  test("keeps readiness values textual and preserves native button states in action slots", () => {
    const html = renderToStaticMarkup(<ResourceSection title="Readiness" extra={<button disabled>Manage access</button>}>
        <ReadinessList items={[{ label: "Connection", value: "Failed", tone: "error" }, { label: "Scope", value: "Granted", tone: "success" }]}/>
        <ResourceActions primary={<button>Retry</button>}><button>Full details</button></ResourceActions>
      </ResourceSection>);
    expect(html).toMatch(/aria-labelledby="([^"]+)".*<h4 id="\1">Readiness/);
    expect(html).toContain('<button disabled="">Manage access</button>');
    expect(html).toContain('<dd>Failed</dd>');
    expect(html).toContain('<dd>Granted</dd>');
    expect(html).toContain('data-tone="error"');
    expect(html).toContain('class="ms-resource-actions-primary"><button>Retry</button>');
    expect(html).toContain('class="ms-resource-actions-secondary"><button>Full details</button>');
  });

  test("safeThemeImageUrl accepts only canonical PNG/WebP data URLs for theme sinks", () => {
    expect(safeThemeImageUrl("https://evil.invalid/scene.png")).toBeUndefined();
    expect(safeThemeImageUrl('data:image/png;base64,bad");')).toBeUndefined();
    expect(safeThemeImageUrl("data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=")).toBe("data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=");
  });
});
