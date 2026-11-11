// Run with an existing Playwright installation; see docs/development.md.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const root = path.resolve(__dirname, '..');
const output = process.env.PRTS_REVIEW_OUTPUT || fs.mkdtempSync(path.join(os.tmpdir(), 'prts-activity-review-'));
const script = fs.readFileSync(path.join(root, 'Better-PRTS-Plus.user.js'), 'utf8');
const resources = JSON.parse(fs.readFileSync(path.join(root, 'resources/data.json'), 'utf8'));
// Use real stage IDs with a fixed schedule so opening/expiry checks remain repeatable.
const activity = JSON.parse(fs.readFileSync(path.join(root, 'resources/activities.json'), 'utf8')).activities[0];
const start = activity.startTime + 60;
activity.endTime = start + 3600;
activity.groups.forEach((group, index) => {
  group.startTime = start - 30 + (index > 1 ? 300 : 0);
  group.endTime = index === 0 ? start + 600 : activity.endTime;
});
const schedule = { schemaVersion: 1, activities: [activity] };
const report = { checks: [], screenshots: [], errors: [] };

async function main() {
  fs.mkdirSync(output, { recursive: true });
  const browser = await chromium.launch({ headless: true, ...(process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : {}) });
  try {
    for (const theme of ['light', 'dark', 'high-contrast']) {
      console.log(`${theme}: activity close recovery and timed updates`);
      const context = await browser.newContext({ viewport: { width: 375, height: 812 }, locale: 'zh-CN', hasTouch: true });
      await context.addInitScript(({ theme, script, resources, schedule }) => {
        localStorage.setItem('theme', JSON.stringify(theme));
        localStorage.setItem('zoot-plus-lang', JSON.stringify('cn'));
        localStorage.setItem('zoot-plus-last-noticed', String(Date.now()));
        window.GM_getValue = (key, fallback) => key === 'prts_plus_resources_v1'
          ? JSON.stringify({ checkedAt: Date.now(), data: resources })
          : key === 'prts_plus_activity_schedule_v1' ? JSON.stringify({data:schedule,checkedAt:Date.now()}) : sessionStorage.getItem(key) ?? (key === 'prts_plus_settings'
            ? JSON.stringify({ activityShortcuts: true, autoLoadMore: false, markFollowedAuthors: false, filterMode: 'NONE', displayMode: 'GRAY', trainingCheck: false, floatingPosition: { top: '40%', isRight: true } }) : fallback);
        window.GM_setValue = (key, value) => {
          if (window.failSettingsSave && key === 'prts_plus_settings') throw new Error('Simulated settings storage failure');
          sessionStorage.setItem(key, value);
        };
        window.GM_addStyle = css => { const style = document.createElement('style'); style.textContent = css; (document.head || document.documentElement).append(style); };
        window.GM_addValueChangeListener = () => 0;
        window.GM_removeValueChangeListener = () => {};
        window.GM_info = { script: { version: script.match(/^\/\/\s*@version\s+(\S+)/m)[1] } };
        window.GM_xmlhttpRequest = options => { queueMicrotask(() => options.onerror?.({})); return { abort() {} }; };
        document.addEventListener('DOMContentLoaded', () => eval(script), { once: true });
      }, { theme, script, resources, schedule });
      const page = await context.newPage();
      page.setDefaultTimeout(15000);
      page.on('pageerror', error => report.errors.push({ theme, message: error.message }));
      await page.route('**/*', route => {
        const request = route.request(), url = new URL(request.url());
        const publicQuery = request.method() === 'POST' && url.hostname === 'prts.maa.plus' && url.pathname === '/set/query';
        if ((!['GET', 'HEAD', 'OPTIONS'].includes(request.method()) && !publicQuery) || /googletagmanager|google-analytics/.test(url.hostname)) return route.abort();
        return route.continue();
      });
      await page.clock.install({ time: new Date(start * 1000) });
      await page.goto('https://prts.plus/', { waitUntil: 'domcontentloaded', timeout: 45000 });
      const panel = page.locator('#prts-activity-shortcuts');
      const close = panel.locator('.prts-activity-close');
      const saved = () => page.evaluate(() => JSON.parse(GM_getValue('prts_plus_settings')).activityShortcuts);
      await panel.waitFor();
      assert.equal(await panel.locator('details').evaluate(el => el.open), false, 'mobile starts collapsed');
      await panel.locator('summary').click();
      await page.evaluate(() => { window.failSettingsSave = true; });
      await close.click();
      await page.getByText('活动浮窗关闭失败', { exact: true }).waitFor();
      await page.clock.fastForward(4000);
      assert.equal(await panel.isVisible(), true, 'periodic sync retains the panel after a failed close');
      assert.equal(await saved(), true);
      assert.equal(await close.evaluate(el => el === document.activeElement), true);
      await page.evaluate(() => { window.failSettingsSave = false; });
      await page.keyboard.press('Enter');
      assert.equal(await saved(), false);
      assert.equal(await panel.count(), 0);
      assert.equal(await page.locator('.prts-float-btn').evaluate(el => el === document.activeElement), true);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.locator('.prts-float-btn').click();
      assert.equal(await panel.count(), 0, 'closing survives a reload');
      await page.locator('#prts-settings-page-button').click();
      await page.getByText('活动关卡快捷浮窗', { exact: true }).click();
      assert.equal(await saved(), true);
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      await panel.waitFor();
      await panel.locator('summary').click();
      const firstStage = panel.locator(`[data-activity-stage="${activity.groups[0].stages[0].id}"]`);
      await page.waitForFunction(id => { const button = document.querySelector(`[data-activity-stage="${id}"]`); return button && !button.disabled; }, activity.groups[0].stages[0].id);
      await firstStage.focus();
      assert.equal(await firstStage.evaluate(el => el === document.activeElement), true);
      const scrollTop = await panel.locator('.prts-activity-body').evaluate(el => { el.scrollTop = 20; return el.scrollTop; });
      await page.clock.fastForward(300000);
      assert.equal(await firstStage.evaluate(el => el === document.activeElement), true, 'opening another group preserves stage focus');
      assert.equal(await panel.locator('.prts-activity-body').evaluate(el => el.scrollTop), scrollTop);
      for (const width of [320, 375, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        const bounds = await panel.boundingBox();
        assert(bounds.x >= 0 && bounds.x + bounds.width <= width + 1);
        assert(bounds.y >= 0 && bounds.y + bounds.height <= 901);
        const file = path.join(output, `${theme}-${width}-activity.png`);
        await page.screenshot({ path: file });
        report.screenshots.push(file);
      }
      await firstStage.focus();
      await page.clock.fastForward(310000);
      assert.equal(await firstStage.isDisabled(), true);
      assert.equal(await panel.locator('summary').evaluate(el => el === document.activeElement), true, 'expired focused stage returns to summary');
      await page.clock.fastForward(3600000);
      assert.equal(await panel.count(), 0);
      assert.equal(await page.locator('.prts-float-btn').evaluate(el => el === document.activeElement), true, 'activity expiry returns focus to settings');
      report.checks.push(`${theme}: default mobile collapse, close failure/periodic sync/retry/focus, reload, immediate re-enable, timed group opening preserves focus and scroll, stage expiry and whole-event expiry, 320/375/1440px`);
      await context.close();
    }

    assert.deepEqual(report.errors, []);
  } finally {
    fs.writeFileSync(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
    await browser.close();
  }
  console.log(`Activity browser checks passed: ${output}`);
}
main().catch(error => { console.error(error); process.exitCode = 1; });
