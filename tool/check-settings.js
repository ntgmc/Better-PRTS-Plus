// Run with an existing Playwright installation; see docs/development.md.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const root = path.resolve(__dirname, '..');
const output = process.env.PRTS_REVIEW_OUTPUT || fs.mkdtempSync(path.join(os.tmpdir(), 'prts-settings-review-'));
const script = fs.readFileSync(path.join(root, 'Better-PRTS-Plus.user.js'), 'utf8');
const resources = JSON.parse(fs.readFileSync(path.join(root, 'resources/data.json'), 'utf8'));
const report = { checks: [], screenshots: [], errors: [] };

async function main() {
  fs.mkdirSync(output, { recursive: true });
  const browser = await chromium.launch({ headless: true, ...(process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : {}) });
  try {
    for (const theme of ['light', 'dark', 'high-contrast']) {
      console.log(`${theme}: settings interaction and save recovery`);
      const context = await browser.newContext({ viewport: { width: 375, height: 812 }, locale: 'zh-CN', hasTouch: true });
      await context.addInitScript(({ theme, script, resources }) => {
        localStorage.setItem('theme', JSON.stringify(theme));
        localStorage.setItem('zoot-plus-lang', JSON.stringify('cn'));
        localStorage.setItem('zoot-plus-last-noticed', String(Date.now()));
        window.GM_getValue = (key, fallback) => key === 'prts_plus_resources_v1'
          ? JSON.stringify({ checkedAt: Date.now(), data: resources })
          : sessionStorage.getItem(key) ?? (key === 'prts_plus_settings'
            ? JSON.stringify({ activityShortcuts: false, autoLoadMore: false, markFollowedAuthors: false }) : fallback);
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
      }, { theme, script, resources });
      const page = await context.newPage();
      page.setDefaultTimeout(15000);
      page.on('pageerror', error => report.errors.push({ theme, message: error.message }));
      await page.route('**/*', route => {
        const request = route.request(), url = new URL(request.url());
        const publicQuery = request.method() === 'POST' && url.hostname === 'prts.maa.plus' && url.pathname === '/set/query';
        if ((!['GET', 'HEAD', 'OPTIONS'].includes(request.method()) && !publicQuery) || /googletagmanager|google-analytics/.test(url.hostname)) return route.abort();
        return route.continue();
      });
      const open = async category => {
        if (await page.locator('.prts-float-btn').getAttribute('aria-expanded') === 'false') await page.locator('.prts-float-btn').click();
        if (await page.locator('.prts-submenu-panel.is-open').count()) await page.keyboard.press('Escape');
        await page.locator(`#prts-settings-${category}-button`).click();
      };
      const saved = key => page.evaluate(key => JSON.parse(GM_getValue('prts_plus_settings'))[key], key);
      const changedLayout = () => page.locator('body').evaluate(body => body.classList.contains('prts-site-redesign'));
      const failSave = value => page.evaluate(value => { window.failSettingsSave = value; }, value);
      await page.goto('https://prts.plus/', { waitUntil: 'domcontentloaded', timeout: 45000 });
      await page.locator('.bp6-card').first().waitFor();
      await open('page');
      const toggle = page.getByRole('checkbox', { name: '全站样式优化', exact: true });
      const label = page.getByText('全站样式优化', { exact: true });
      const error = page.locator('#prts-page-panel .prts-settings-error');
      assert.equal(await toggle.isChecked(), false, 'existing default is preserved');
      await label.tap();
      assert.equal(await toggle.isChecked(), true, 'touching the setting name toggles exactly once');
      assert.equal(await saved('siteRedesign'), true);
      assert.equal(await changedLayout(), true);
      await toggle.focus();
      await page.keyboard.press('Space');
      assert.equal(await toggle.isChecked(), false);
      assert.equal(await changedLayout(), false);
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(() => document.activeElement?.dataset.prtsConfigKey), 'popoverAvatars');
      await failSave(true);
      await label.click();
      assert.equal(await toggle.isChecked(), false);
      assert.equal(await saved('siteRedesign'), false);
      await error.waitFor({ state: 'visible' });
      assert.match(await error.textContent(), /已恢复原设置.*重试/);
      await page.waitForTimeout(3300); // Cover the periodic page sync that used to apply unsaved values.
      assert.equal(await changedLayout(), false);
      for (const width of [320, 375, 1440]) {
        await page.setViewportSize({ width, height: width === 1440 ? 1000 : 812 });
        await page.waitForTimeout(250);
        const bounds = await page.locator('#prts-page-panel').boundingBox();
        const errorBounds = await error.boundingBox();
        assert(bounds.x >= 0 && bounds.x + bounds.width <= width + 1);
        assert(bounds.y >= 0 && bounds.y + bounds.height <= (width === 1440 ? 1000 : 812) + 1);
        assert(errorBounds.y >= bounds.y && errorBounds.y + errorBounds.height <= bounds.y + bounds.height);
        assert.equal(await page.locator('#prts-page-panel').evaluate(el => el.scrollWidth > el.clientWidth), false);
        const file = path.join(output, `${theme}-${width}-save-error.png`);
        await page.screenshot({ path: file });
        report.screenshots.push(file);
      }
      await failSave(false);
      await label.click();
      assert.equal(await toggle.isChecked(), true);
      assert.equal(await error.isVisible(), false);
      await failSave(true);
      await toggle.focus();
      await page.keyboard.press('Space');
      assert.equal(await toggle.isChecked(), true, 'failed disabling preserves the enabled state');
      assert.equal(await saved('siteRedesign'), true);
      assert.equal(await changedLayout(), true);
      await failSave(false);
      await page.keyboard.press('Space');
      assert.equal(await toggle.isChecked(), false);
      assert.equal(await error.isVisible(), false);
      await label.click();
      await page.reload({ waitUntil: 'domcontentloaded' });
      await open('page');
      assert.equal(await toggle.isChecked(), true, 'successful settings survive reload');
      assert.equal(await changedLayout(), true);
      await open('cards');
      const detailed = page.getByRole('button', { name: '完整', exact: true });
      const compact = page.getByRole('button', { name: '缩略', exact: true });
      await failSave(true);
      await detailed.click();
      assert.equal(await compact.getAttribute('aria-pressed'), 'true');
      assert.equal(await detailed.getAttribute('aria-pressed'), 'false');
      await page.locator('#prts-cards-panel .prts-settings-error').waitFor({ state: 'visible' });
      await failSave(false);
      await detailed.click();
      assert.equal(await detailed.getAttribute('aria-pressed'), 'true');
      assert.equal(await page.locator('#prts-cards-panel .prts-settings-error').isVisible(), false);
      await open('accounts');
      const downloadEvent = page.waitForEvent('download');
      await page.getByRole('button', { name: '导出全部配置', exact: true }).click();
      const backup = path.join(output, `${theme}-backup.json`);
      await (await downloadEvent).saveAs(backup);
      await open('page');
      await label.click();
      assert.equal(await saved('siteRedesign'), false);
      await open('accounts');
      const chooserEvent = page.waitForEvent('filechooser');
      await page.getByRole('button', { name: '导入全部配置', exact: true }).click();
      await (await chooserEvent).setFiles(backup);
      await page.getByRole('button', { name: '确认导入', exact: true }).click();
      await page.getByText('全部配置导入成功', { exact: true }).waitFor();
      await open('page');
      assert.equal(await toggle.isChecked(), true);
      assert.equal(await changedLayout(), true);
      assert.equal(await saved('trainingPromptStyle'), 'DETAILED');
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('#prts-settings-page-button').evaluate(el => el === document.activeElement), true);
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('.prts-float-btn').evaluate(el => el === document.activeElement), true);
      assert.equal(await page.locator('.prts-float-btn').getAttribute('aria-expanded'), 'false');
      report.checks.push(`${theme}: label touch/click, Space/Tab/Escape, default/on/off, failed enable/disable/choice, retry, periodic sync, reload, real backup export/restore, 320/375/1440px`);
      await context.close();
    }
    assert.deepEqual(report.errors, []);
  } finally {
    fs.writeFileSync(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
    await browser.close();
  }
  console.log(`Settings browser checks passed: ${output}`);
}
main().catch(error => { console.error(error); process.exitCode = 1; });
