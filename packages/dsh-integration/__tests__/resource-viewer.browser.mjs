import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { resourceStyles } from "../image/resources/styles.mjs";
import { renderPanel, withResourceLocale } from "./resource-viewer-fixture.mjs";

const run = promisify(execFile);
const browser = async (...args) => (await run("agent-browser", ["--session", `resource-viewer-${process.pid}`, ...args])).stdout;
const panel = withResourceLocale("en", () => renderPanel({
  context: { organizationName: "W".repeat(96), accountName: "Member" }, resources: [],
}, {}, { category: "extensionResource" }));
const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(
  `<!doctype html><meta name="viewport" content="width=device-width"><style>${resourceStyles}</style>${panel}`,
  { headers: { "Content-Type": "text/html; charset=utf-8" } },
) });
try {
  for (const width of [375, 600, 1280]) {
    await browser("set", "viewport", String(width), "800");
    await browser("open", server.url.href);
    await browser("wait", ".msr-list-heading h2");
    const result = await browser("--json", "eval", `(() => {
      const title = document.querySelector('.msr-list-heading h2');
      const box = title.parentElement.getBoundingClientRect();
      const input = document.querySelector('.msr-list-heading input').getBoundingClientRect();
      return [title.textContent, title.parentElement.scrollWidth <= title.parentElement.clientWidth, input.width >= 150,
        input.right <= innerWidth, box.right <= input.left || box.bottom <= input.top];
    })()`);
    assert.deepEqual(JSON.parse(result).data.result, ["Available extension resources", true, true, true, true], `viewport ${width}`);
  }
  console.log("PASS: long resource headings preserve search space on phone, tablet and desktop");
} finally {
  server.stop(true);
  await browser("close");
}
