import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { TableDateTime } from "@mothership/ui";

test("table timestamps show local dates and padded 24-hour time, including seconds at midnight", () => {
  const value = new Date(2026, 0, 2, 0, 4, 5).toISOString();
  const markup = renderToStaticMarkup(<TableDateTime value={value}/>);

  expect(markup).toContain(`dateTime="${value}"`);
  expect(markup).toContain("<span>2026/1/2</span>");
  expect(markup).toContain("<span>00:04:05</span>");
  expect(markup).toStartWith('<time class="ms-table-date-time"');
});

test.each([null, undefined, "", "invalid", "2026-13-32T00:00:00Z"])("missing or invalid table timestamps show a dash (%s)", (value) => {
  expect(renderToStaticMarkup(<TableDateTime value={value}/>)).toBe("—");
});
