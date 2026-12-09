import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

// Run against plugin-market-ui.preview.ts so tab changes reach the production visibility listener.
const run = promisify(execFile);
const browser = async (...args) => (await run("agent-browser", ["--session", "submission-visibility-" + process.pid, ...args])).stdout;
const evaluate = async code => JSON.parse(await browser("--json", "eval", code)).data.result;
const origin = "http://127.0.0.1:" + (process.env.PORT ?? 4195);
const position = '({ page: scrollY, drawer: document.querySelector("dialog[open] .mp-body")?.scrollTop })';
try {
  await browser("open", origin);
  const [main] = (await browser("tab", "list")).match(/t\d+(?=\])/);
  await browser("tab", "new", "about:blank");
  const [, other] = (await browser("tab", "list")).match(/→\s*\[(t\d+)\]/);
  await browser("tab", main);
  for (const [width, height, scenario] of [
    [1280, 600, ""], [390, 680, ""], [390, 680, "denyOnReturn"], [1280, 600, "withdrawOnReturn"],
  ]) {
    await browser("set", "viewport", String(width), String(height));
    await browser("open", origin + "/?records&pending&pauseOnReturn&" + scenario);
    await browser("wait", ".mp-record-table button");
    await evaluate('document.querySelector(".mp-record-table button").click()');
    await browser("wait", ".mp-submission-frozen-note");
    await evaluate('scrollTo(0,180); document.querySelector(".mp-body").scrollTop=115');
    assert.deepEqual(await evaluate(position), { page: 180, drawer: 115 });
    await browser("tab", other);
    await browser("tab", main);
    await browser("wait", "--fn", 'typeof window.finishCatalogRead === "function"');
    assert.equal(await evaluate('!!document.querySelector("dialog[open]")'), true);
    assert.equal(await evaluate('!!document.querySelector(".mp-submission-frozen-note")'), false);
    await evaluate('window.finishCatalogRead()');
    if (!scenario) {
      await browser("wait", ".mp-submission-frozen-note");
      assert.deepEqual(await evaluate(position), { page: 180, drawer: 115 });
    } else {
      await browser("wait", "--fn", scenario === "denyOnReturn"
        ? 'document.body.innerText.includes("访问已失效")'
        : 'document.querySelector(".mp-record-table tbody tr")?.innerText.includes("已撤回")');
      assert.equal(await evaluate('!!document.querySelector("dialog[open]")'), false);
      const message = await evaluate('document.querySelector("[role=status]").innerText');
      assert.match(message, scenario === "denyOnReturn" ? /访问已失效/ : /撤回/);
    }
  }
  console.log("Submission drawer, scroll restoration, withdrawal and access loss verified.");
} finally {
  await browser("close");
}
