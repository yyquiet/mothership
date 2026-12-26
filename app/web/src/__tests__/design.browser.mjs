import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import assert from "node:assert/strict";

const run = promisify(execFile);
const { DESIGN_SCREENSHOTS: output, DESIGN_BASELINE: baseline } = process.env;
if (baseline && (!output || realpathSync(baseline) === realpathSync(output)))
  throw new Error("Use separate existing DESIGN_BASELINE and DESIGN_SCREENSHOTS directories.");
const differences = [];
const capture = async name => {
  if (!output) return;
  // Capture the loading icon at a fixed phase without discarding changes elsewhere.
  await evaluate(`
    await doc.fonts.ready;
    await Promise.all(all("img").map(img => img.decode().catch(() => {})));
    await Promise.allSettled(doc.getAnimations().map(animation => {
      if (animation.effect?.getTiming().iterations !== Infinity) return animation.finished;
      animation.pause();
      animation.currentTime = 0;
      return animation.ready;
    }));
    await new Promise(resolve => w.requestAnimationFrame(() => w.requestAnimationFrame(resolve))); return true`);
  await browser("screenshot", resolve(output, name + ".png"));
  if (!baseline) return;
  const { stdout } = await browser("--json", "diff", "screenshot", "--baseline", resolve(baseline, name + ".png"),
    "--output", resolve(output, name + ".diff.png"), "--threshold", "0.1");
  const { data } = JSON.parse(stdout);
  if (!data.match) differences.push({ name, pixels: data.differentPixels, size: data.dimensionMismatch });
};
const session = "ms-design-" + crypto.randomUUID();
const browser = (...args) => run("agent-browser", ["--session", session, "--init-script", "app/web/src/__tests__/chinese-browser.js", ...args], { timeout: 30000 });
const evaluate = async code => JSON.parse((await browser("--json", "eval", `(async () => {
  const frame = document.querySelector('iframe');
  const w = frame.contentWindow, doc = frame.contentDocument;
  const all = selector => [...doc.querySelectorAll(selector)];
  const one = selector => doc.querySelector(selector);
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const choose = async (index, option) => {
    const input = index === -1 ? one('header .ant-select-input') : all('.lab-tools .ant-select-input')[index];
    input.dispatchEvent(new w.MouseEvent('mousedown', { bubbles: true }));
    await wait(200);
    const choices = all('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option');
    choices[option].click();
    await wait(320);
  };
  ${code}
})()`)).stdout).data.result;
const click = selector => evaluate(`one(${JSON.stringify(selector)}).click(); await wait(400); return true`);
const choose = (index, option) => evaluate(`await choose(${index}, ${option}); return true`);
const fits = async () => assert(await evaluate('return doc.documentElement.scrollWidth <= w.innerWidth && !!one(".ms-page")'), 'missing page or horizontal overflow');
try {
  await browser("set", "viewport", "1440", "900");
  await browser("set", "media", "light", "reduced-motion");
  await browser("open", `http://127.0.0.1:${Number(process.env.WEB_PORT ?? 5173)}/design.html`);
  await browser("wait", "--fn", `!!document.querySelector('iframe')?.contentDocument?.querySelector('.ms-resource-row-button')`);
  await choose(0, 4);
  for (const [index, name, expected] of [
    [1, "forest", [16, 12, 8, 9, 38, 28, 16, 8, 16]],
    [0, "illustrated", [14, 10, 6, 6, 36, 26, 16, 8, 14]],
  ]) {
    await choose(1, index);
    await fits();
    const measurements = await evaluate(`
      const px = (selector, prop = "borderTopLeftRadius") => parseFloat(w.getComputedStyle(one(selector))[prop]);
      return [px(".lab-specimens .ant-card"), px(".ms-version"), px(".ms-version pre"),
        px(".ms-toolbar button"), px(".ms-toolbar button", "height"), px(".ms-page-heading h2", "fontSize"),
        px(".ms-page", "gap"), px(".ms-toolbar", "columnGap"), px(".ant-table-container")]`);
    assert.deepEqual(measurements, expected, name + " card, inset, code, control, heading, gaps and table");
    await capture(name + "-controls-zh");
    await click(".ms-page-heading .ant-btn-primary");
    assert.equal(await evaluate('return w.getComputedStyle(one(".ant-drawer-open .ms-work-drawer")).borderRadius'), "0px");
    assert.equal(await evaluate('return w.getComputedStyle(one(".ant-drawer-open #name")).borderRadius'), expected[3] + "px");
    await evaluate(`
      one(".ant-drawer-open #status").dispatchEvent(new w.MouseEvent("mousedown", { bubbles: true }));
      await wait(200);
      all(".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option")[1].click();
      await wait(320); return true`);
    await click(".ant-drawer-open .ant-drawer-footer button");
    assert(await evaluate('return one(".ant-modal-confirm")?.innerText.includes("放弃本次未保存的修改")'), "protect status-only changes");
    await click(".ant-modal-confirm .ant-btn-dangerous");
    assert(await evaluate('return !one(".ant-drawer-open") && one(".ant-table").innerText.includes("已启用")'));
  }
  await choose(1, 1);
  await browser("set", "viewport", "320", "844");
  await choose(-1, 1);
  await fits();
  await click(".lab-recipes details summary");
  assert(await evaluate('return one(".lab-recipes details[open]").innerText.includes("primary action")'));
  await fits();
  await click(".ms-page-heading .ant-btn-primary");
  assert(await evaluate('return one(".ant-drawer-open .ms-work-drawer").getBoundingClientRect().width <= 320'));
  await capture("forest-drawer-en-320");
  await click(".ant-drawer-open .ant-drawer-footer button");
  await click(".lab-confirm");
  assert(await evaluate('const box = one(".ant-modal").getBoundingClientRect(); return box.left >= 0 && box.right <= w.innerWidth && Math.abs(box.top + box.height/2 - w.innerHeight/2) < 20'));
  await click(".ant-modal-confirm .ant-btn");
  await browser("set", "viewport", "1440", "900");
  await choose(-1, 0);
  await choose(1, 0);
  await choose(0, 0);
  const toolbarOffsets = new Set();
  for (let page = 0; page < 4; page++) {
    if (page) await choose(0, page);
    await fits();
    assert.equal(await evaluate('return all(".ms-resource-row").length'), 10);
    assert(await evaluate('return !!one(".ms-resource-view .ms-resource-toolbar") && all(".ms-resource-row-labels span").length === 3'));
    assert(await evaluate('return !!one(".ms-resource-inspector-body .ms-resource-section-extra button")'));
    const layout = await evaluate(`const bounds = selector => one(selector).getBoundingClientRect();
      const toolbar = bounds(".ms-resource-toolbar").top;
      return {
        headerHeight: Math.round(bounds(".ms-page-heading").height),
        offset: Math.round(toolbar - bounds(".ms-page-heading").top),
        aligned: Math.abs(toolbar - bounds(".ms-resource-browser-inspector").top) < 1,
        sections: all(".ms-resource-section h4").map(el => el.innerText.trim()),
      }`);
    assert.equal(layout.headerHeight, 187, "use the compact directory header height at 1440px without the console top bar");
    assert(layout.aligned, "inspector must start alongside the filters");
    toolbarOffsets.add(layout.offset);
    if (page === 0) {
      assert.deepEqual(layout.sections, ["模型详情", "使用授权", "操作"]);
      assert(await evaluate('return !one(".model-gateway-actions") && !one(".model-gateway-tabs .ant-tabs-nav").getClientRects().length'),
        "model-only users have no budget or usage navigation");
      await click('.ms-resource-inspector details > summary');
      assert(await evaluate('return !!one(".ms-resource-inspector details[open] .ant-descriptions")'));
      await click('.ms-resource-inspector details > summary');
      for (const [action, title] of [["测试连接", "测试连接"], ["启用候选版本 v2", "启用候选版本"], ["停用模型", "停用模型"], ["删除模型", "删除模型"]]) {
        await evaluate(`all('.ms-resource-inspector-body button').find(b => b.textContent.trim() === "${action}").click(); await wait(350); return true`);
        assert.equal(await evaluate('return one(".ant-modal-title").innerText'), title + " · Odyssey");
        await click('.ant-modal-footer button');
      }
      await click('.ms-resource-row:nth-child(4) button');
      assert(await evaluate('return ["当前启用 v1","候选验证失败"].every(label => one(".ms-resource-inspector").innerText.includes(label))'));
      await capture("illustrated-models-zh");
    }
    await click('.ms-resource-browser .ant-pagination-item-2 a');
    await click('.ms-resource-row:nth-child(2) button');
    assert.equal(await evaluate('return one(".ms-resource-inspector-title").innerText'), 'Artemis');
    await choose(1, 1);
    if (page === 0) await capture("forest-models-zh");
    assert(await evaluate('return one(".ms-resource-row[data-current=true]")?.innerText.includes("Artemis")'), "retain selected row");
    await choose(1, 0);
    assert.equal(await evaluate('return one(".ms-resource-inspector-title").innerText'), 'Artemis');
    await click('.ms-resource-browser .ant-pagination-item-1 a');
    await click('.ms-resource-row:nth-child(3) button');
    assert.equal(await evaluate('return one(".ms-resource-inspector-title").innerText'), 'Gemini');
    assert(await evaluate('return all(".ms-resource-row img").every(img => img.naturalWidth > 0)'));
    const scene = await evaluate(`const image = one(".ms-page-heading-scene img");
      await image.decode();
      const card = one(".ms-resource-inspector img");
      return image.clientWidth > 0 && !!card?.naturalWidth && card.src !== image.src`);
    assert(scene, "use the shared panorama and the resource illustration");
    if (page !== 0) {
      await click(".ms-resource-inspector details > summary");
      assert(await evaluate(`return one(".ms-resource-inspector details").innerText.includes("${["", "Gemini", "references/guide.md", "lookup"][page]}")`));
    }
    await evaluate(`all('.ms-resource-inspector-body button').find(b => b.textContent.trim() === '管理授权').click(); await wait(400); return true`);
    assert(await evaluate('return !!one(".ant-drawer-open") && doc.body.innerText.includes("Kepler")'), `grant drawer ${page}`);
    await click('#resource-grant-mode input[value="none"]');
    await click('.ant-drawer-open .ant-drawer-footer .ant-btn-primary');
    assert(await evaluate('return doc.body.innerText.includes("确认收窄授权")'), `narrowing review ${page}`);
    assert(await evaluate('return one(".ant-drawer-body").innerText.includes("本次授权变更")'));
    if (page === 1) await capture("illustrated-grant-zh");
    await choose(1, 1);
    assert(await evaluate(`return one('#resource-grant-mode input[value="none"]').checked && doc.body.innerText.includes("确认收窄授权")`), `preserve review ${page}`);
    await choose(1, 0);
    await click('.ant-drawer-open .ant-drawer-footer .ant-btn-primary');
    assert(await evaluate('return !one(".ant-drawer-open")'), `save only to memory ${page}`);
    await choose(1, 1);
    assert(await evaluate('return !!one(".ms-resource-browser") && one(".ms-resource-inspector-title").innerText === "Gemini"'));
    await choose(1, 0);
    assert.equal(await evaluate('return one(".ms-resource-inspector-title").innerText'), 'Gemini');
  }
  assert.equal(toolbarOffsets.size, 1, "all four resource pages share one desktop header and filter baseline");
  await choose(0, 1);
  await click(".ms-resource-row:nth-child(3) button");
  const art = await evaluate('return one(".ms-resource-inspector img").src');
  await evaluate(`const el = one('.ms-page input'); Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype,'value').set.call(el,'Gemi'); el.dispatchEvent(new w.Event('input',{ bubbles:true })); await wait(200); return true`);
  assert.equal(await evaluate('return one(".ms-resource-inspector img").src') === art, true);
  await evaluate('one(".ms-resource-inspector img").dispatchEvent(new w.Event("error")); await wait(100); return true');
  assert(await evaluate('return !!one(".ms-resource-drawing-subject svg") && !one(".ms-resource-inspector img")'));
  await choose(2, 4);
  assert.equal(await evaluate('return all(".ms-resource-inspector-body button[data-resource-handoff]").length'), 1);
  await choose(1, 1);
  assert(await evaluate('return !all(".ms-resource-inspector-body button").some(button => ["授权", "编辑", "删除", "停用"].includes(button.textContent.trim()))'));
  await choose(1, 0);
  await choose(2, 0);
  await evaluate(`const el = one('.ms-page input'); Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype,'value').set.call(el,'Gemi'); el.dispatchEvent(new w.Event('input',{ bubbles:true })); await wait(200); return true`);
  await choose(-1, 1);
  await choose(1, 1);
  await choose(1, 0);
  assert.equal(await evaluate('return one(".ms-page input").value'), 'Gemi');
  await click('.ms-appearance-switcher');
  await click('[data-menu-id$="-dark"]');
  assert.equal(await evaluate('return doc.documentElement.dataset.msTheme'), 'dark');
  assert.equal(await evaluate('return doc.documentElement.lang'), 'en-US');
  await browser('set', 'viewport', '1280', '720');
  await capture("illustrated-agent-en-dark");
  await choose(0, 0);
  for (const state of [1, 2, 3, 4, 5, 0]) {
    await choose(2, state);
    await fits();
    if (state === 4) {
      assert.equal(await evaluate('return all(".ms-resource-inspector-body button[data-resource-handoff]").length'), 1);
      await choose(1, 1);
      assert(await evaluate('return !all(".ms-resource-inspector-body button").some(button => ["Test", "Edit", "Access", "Switch", "Delete", "Disable"].includes(button.textContent.trim()))'));
      await choose(1, 0);
    }
  }
  for (const width of [768, 390, 320]) {
    await browser('set', 'viewport', String(width), '844');
    await browser('wait', '300');
    await fits();
    assert(await evaluate(`return all(".ms-resource-row-status .ms-resource-status").every(badge =>
      badge.scrollWidth <= badge.clientWidth + 1 && (badge.innerText.trim() !== "Enabled" || badge.offsetHeight <= 30))`),
      "short status labels must not wrap or overflow at " + width);
    await click('.ms-resource-row:nth-child(3) button');
    assert(await evaluate('return !!one("dialog[open]") && one("dialog").scrollWidth <= w.innerWidth'));
    await capture("illustrated-model-en-dark-" + width);
    await browser('back');
    await browser('wait', '300');
    assert(await evaluate('return !one("dialog[open]") && doc.activeElement === one(".ms-resource-row:nth-child(3) button")'));
  }
  await choose(1, 1);
  await fits();
  await capture("standard-mobile-en-dark");
  await choose(1, 0);
  await click('.ms-resource-row:nth-child(3) button');
  await click('.ms-resource-inspector-body button');
  assert(await evaluate('return !one("dialog[open]") && !!one(".ant-drawer-open")'));
  assert.deepEqual(await evaluate(`return w.performance.getEntriesByType('resource').filter(entry => new URL(entry.name).pathname.startsWith('/api/')).map(e => e.name)`), []);
  assert.deepEqual(differences, [], "Review screenshot changes in DESIGN_SCREENSHOTS");
  console.log('PASS handbook: geometry, unsaved controls, four grant drawers, theme and language changes, filter, states, compact history and focus, no API calls');
} catch (error) {
  console.error(await evaluate('return doc.body.innerText.slice(0, 480)').catch(() => 'No preview frame'));
  console.error((await browser('errors')).stdout.slice(0, 500));
  throw error;
} finally {
  await browser('close');
}
