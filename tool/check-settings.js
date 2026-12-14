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
const updatesOnly = process.env.PRTS_REVIEW_SCOPE === 'updates';

async function checkFiltersAndDragging(page, context, theme, saved, failSave) {
  const cases = [
    ['#btn-perfect', 'filterMode', 'NONE', 'PERFECT'],
    ['#btn-support', 'filterMode', 'NONE', 'SUPPORT'],
    ['#btn-training', 'trainingCheck', false, true],
    ['#btn-setting', 'displayMode', 'GRAY', 'HIDE']
  ];
  await failSave(true);
  for (const [id, key, initial] of cases) {
    await page.locator(id).click();
    assert.equal(await saved(key), initial);
    assert.equal(await page.locator(id).getAttribute('aria-pressed'), 'false');
  }
  await page.waitForTimeout(3300);
  for (const [id] of cases) assert.equal(await page.locator(id).getAttribute('aria-pressed'), 'false', 'periodic sync cannot apply failed filter changes');
  await page.locator('#btn-perfect').click();
  assert.equal(await page.locator('.prts-toast.error:not(.is-leaving)').count(), 1, 'repeated filter failures share one visible message');
  const failure = path.join(output, `${theme}-filter-save-error.png`);
  await page.screenshot({ path: failure });
  report.screenshots.push(failure);
  await failSave(false);
  for (const [id, key, initial, enabled] of cases) {
    const button = page.locator(id);
    await button.focus();
    await page.keyboard.press('Enter');
    assert.equal(await saved(key), enabled);
    assert.equal(await button.getAttribute('aria-pressed'), 'true');
    await failSave(true);
    await page.keyboard.press('Enter');
    assert.equal(await saved(key), enabled);
    assert.equal(await button.getAttribute('aria-pressed'), 'true', 'a failed disable preserves the active mode');
    await failSave(false);
    await page.keyboard.press('Enter');
    assert.equal(await saved(key), initial);
    assert.equal(await button.getAttribute('aria-pressed'), 'false');
  }
  await page.locator('#btn-support').click();
  await page.locator('#btn-training').click();
  await page.locator('#btn-setting').click();
  await page.reload({ waitUntil: 'domcontentloaded' });
  for (const id of ['#btn-support', '#btn-training', '#btn-setting']) {
    assert.equal(await page.locator(id).getAttribute('aria-pressed'), 'true', 'filters survive reload');
    await page.locator(id).click();
  }
  const ball = page.locator('.prts-float-btn');
  const container = page.locator('#prts-float-container');
  const hit = await ball.boundingBox();
  assert(hit.width >= 44 && hit.height >= 44 && hit.x >= 0 && hit.x + hit.width <= 375);
  assert.equal(await ball.locator('svg').evaluate(node => getComputedStyle(node).opacity), '1');
  await ball.tap();
  await page.locator('#prts-settings-accounts-button').tap();
  await page.locator('#prts-settings-skland-sync-button').tap();
  assert.equal(await page.locator('#prts-settings-panel:visible, .prts-submenu-panel:visible').count(), 1);
  await page.locator('#prts-skland-sync-panel .prts-submenu-close').tap();
  assert.equal(await page.evaluate(() => document.activeElement.id), 'prts-settings-skland-sync-button');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  assert(await ball.evaluate(node => node === document.activeElement));
  const drag = async (x, y) => {
    await ball.focus();
    await page.waitForTimeout(400);
    const start = await ball.boundingBox();
    await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
    await page.mouse.down();
    await page.mouse.move(x, y, { steps: 12 });
    await page.mouse.up();
    await page.waitForTimeout(400);
  };
  const assertPosition = async position => {
    const actual = await container.evaluate(el => ({ top: parseFloat(el.style.top), right: el.classList.contains('snap-right'), dragging: el.classList.contains('is-dragging') }));
    assert.equal(actual.dragging, false);
    assert.equal(actual.right, position.isRight);
    assert(Math.abs(actual.top - parseFloat(position.top) / 100 * 812) < 2);
  };
  const original = await saved('floatingPosition');
  await failSave(true);
  await drag(35, 180);
  assert.deepEqual(await saved('floatingPosition'), original);
  await assertPosition(original);
  await page.getByText('悬浮球位置保存失败', { exact: true }).last().waitFor();
  await failSave(false);
  await drag(35, 180);
  const moved = await saved('floatingPosition');
  assert.equal(moved.isRight, false);
  await assertPosition(moved);
  assert.equal(await ball.getAttribute('aria-expanded'), 'false', 'dragging does not open settings');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await ball.waitFor();
  await assertPosition(moved);
  // Chromium sends a genuine pointercancel through its touch input pipeline.
  const writes = await page.evaluate(() => window.settingsWrites || 0);
  await ball.focus();
  await page.waitForTimeout(400);
  const point = await ball.boundingBox();
  const cdp = await context.newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: point.x + 24, y: point.y + 24 }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 340, y: 280 }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
  await cdp.detach();
  assert.equal(await page.evaluate(() => window.settingsWrites || 0), writes, 'cancelled dragging never writes storage');
  assert.deepEqual(await saved('floatingPosition'), moved);
  await assertPosition(moved);
  await ball.focus();
  await page.keyboard.press('Enter');
  await page.locator('#prts-settings-page-button').click();
  const file = path.join(output, `${theme}-left-settings-after-cancel.png`);
  await page.screenshot({ path: file });
  report.screenshots.push(file);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await drag(340, 350);
  const right = await saved('floatingPosition');
  assert.equal(right.isRight, true);
  await assertPosition(right);
  report.checks.push(`${theme}: all filter buttons fail/retry/on/off/reload, drag write failure and retry, both edges, reload, touch cancel without a write, settings usable after cancel`);
}

async function checkCompositionInput(page, theme) {
  await page.locator('.prts-float-btn').click();
  await page.locator('#prts-settings-accounts-button').click();
  await page.getByRole('button', { name: '重命名 账号 1', exact: true }).click();
  const input = page.getByRole('textbox', { name: '账号昵称' });
  const state = () => page.evaluate(() => JSON.parse(GM_getValue('prts_plus_accounts_data')));
  const original = await state();
  await input.fill('zhongwen');
  for (const event of [{ key: 'Enter', isComposing: true }, { key: 'Escape', isComposing: true }, { key: 'Enter', keyCode: 229 }]) {
    await input.dispatchEvent('keydown', { ...event, bubbles: true, cancelable: true });
    assert.equal(await page.locator('#prts-modal').isVisible(), true);
    assert.equal(await input.inputValue(), 'zhongwen');
    assert.deepEqual(await state(), original, 'candidate selection never renames an account');
  }
  await input.fill('中文昵称');
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: '重命名 中文昵称', exact: true }).waitFor();
  assert.equal((await state()).accountMeta[1].label, '中文昵称');
  await page.getByRole('button', { name: '添加账号', exact: true }).click();
  await input.fill('新账号');
  await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true });
  assert.equal(Object.keys((await state()).accountsData).length, Object.keys(original.accountsData).length);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#prts-modal').count(), 0);
  await page.getByRole('button', { name: '导入干员数据', exact: true }).click();
  const textarea = page.locator('#prts-import-textarea');
  await textarea.fill('阿米娅\n克洛丝');
  for (const event of [{ key: 'Escape', isComposing: true }, { key: 'Escape', keyCode: 229 }]) {
    await textarea.dispatchEvent('keydown', { ...event, bubbles: true, cancelable: true });
    assert.equal(await page.locator('#prts-import-dialog').isVisible(), true);
    assert.equal(await textarea.inputValue(), '阿米娅\n克洛丝');
  }
  await page.setViewportSize({ width: 375, height: 812 });
  const file = path.join(output, `${theme}-import-composition.png`);
  await page.screenshot({ path: file });
  report.screenshots.push(file);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#prts-import-dialog').count(), 0);
  assert.equal(await page.getByRole('button', { name: '导入干员数据', exact: true }).evaluate(el => el === document.activeElement), true);
  assert.deepEqual((await state()).accountsData, original.accountsData, 'cancelling import preserves operator data');
  report.checks.push(`${theme}: simulated IME Enter/Escape/229 preserve rename/add/import dialogs and data; normal Enter saves, normal Escape cancels and restores focus`);
}

async function checkBackupFailure(page, theme) {
  const backup = JSON.parse(fs.readFileSync(path.join(output, `${theme}-backup.json`), 'utf8'));
  backup.accountsData[1] = ['阿米娅'];
  backup.accountsTraining[1] = {};
  backup.accountMeta[1].label = '备份验证账号';
  backup.preferences.filterMode = 'PERFECT';
  backup.preferences.config.siteRedesign = false;
  const file = path.join(output, `${theme}-failure-backup.json`);
  fs.writeFileSync(file, JSON.stringify(backup));
  // Synthetic credentials stay in the isolated script store and are never sent to a service.
  await page.evaluate(() => sessionStorage.setItem('prts_plus_skland_sync', JSON.stringify({
    consentVersion: 2, mode: 'plaintext', plaintextConsentVersion: 1, autoRefresh: false,
    accounts: { 1: { uid: '111111111', credential: 'test-simulated-credential' } }
  })));
  const snapshot = () => page.evaluate(() => Object.fromEntries(
    ['prts_plus_accounts_data', 'prts_plus_settings', 'prts_plus_skland_sync'].map(key => [key, GM_getValue(key)])));
  const original = await snapshot();
  const restore = async () => {
    if (await page.locator('.prts-float-btn').getAttribute('aria-expanded') === 'false') await page.locator('.prts-float-btn').click();
    if (await page.locator('#prts-settings-accounts-button').getAttribute('aria-expanded') === 'false') await page.locator('#prts-settings-accounts-button').click();
    const importButton = page.getByRole('button', { name: '导入全部配置', exact: true });
    const chooser = page.waitForEvent('filechooser');
    await importButton.click();
    await (await chooser).setFiles(file);
    await page.getByRole('button', { name: '确认导入', exact: true }).click();
  };
  for (const key of ['prts_plus_skland_sync', 'prts_plus_accounts_data', 'prts_plus_settings']) {
    await page.evaluate(key => { window.failRestoreKey = key; }, key);
    await restore();
    await page.getByText('未能保存备份，已保留原账号、设置和森空岛凭据。请重试。', { exact: true }).last().waitFor();
    assert.deepEqual(await snapshot(), original, `${key}: restores all previously written values`);
    await page.waitForTimeout(3300);
    assert.equal(await page.getByRole('button', { name: '重命名 中文昵称', exact: true }).count(), 1);
    assert.equal(await page.locator('body').evaluate(el => el.classList.contains('prts-site-redesign')), true);
  }
  await page.evaluate(() => { window.failRestoreKey = null; });
  await page.reload({ waitUntil: 'domcontentloaded' });
  assert.deepEqual(await snapshot(), original, 'failed restore leaves original values intact after reload');
  await restore();
  await page.getByText('全部配置导入成功', { exact: true }).last().waitFor();
  const result = await snapshot();
  assert.equal(JSON.parse(result.prts_plus_accounts_data).accountMeta[1].label, '备份验证账号');
  assert.deepEqual(JSON.parse(result.prts_plus_accounts_data).accountsData[1], ['阿米娅']);
  assert.equal(JSON.parse(result.prts_plus_settings).siteRedesign, false);
  assert.equal(JSON.parse(result.prts_plus_settings).filterMode, 'PERFECT');
  assert.deepEqual(JSON.parse(result.prts_plus_skland_sync).accounts, {});
  report.checks.push(`${theme}: backup failure at each of three storage writes restores all original data, preserves page state and reload, retry restores backup and clears credentials`);
}

async function checkUpdateFeedback(page, theme) {
  await page.locator('.prts-float-btn').click();
  await page.locator('#prts-settings-about-button').click();
  const button = page.locator('.prts-about-update');
  const requests = () => page.evaluate(() => window.updateRequests.length);
  const before = await requests();
  assert(before > 0, 'background update download is pending');
  await button.click();
  assert.equal(await button.getAttribute('aria-busy'), 'true');
  assert.equal(await button.getAttribute('aria-disabled'), 'true');
  assert.equal(await button.textContent(), '正在检查…');
  await page.keyboard.press('Enter');
  assert.equal(await requests(), before, 'joining and repeated clicks never duplicate downloads');
  for (const width of [320, 375, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(250);
    const bounds = await button.boundingBox();
    assert(bounds.x >= 0 && bounds.x + bounds.width <= width + 1);
    const file = path.join(output, `${theme}-${width}-update-pending.png`);
    await page.screenshot({ path: file });
    report.screenshots.push(file);
  }
  await page.evaluate(() => window.updateRequests.splice(0).forEach(request => request.onerror()));
  await page.getByText('检查脚本更新失败', { exact: true }).waitFor();
  await page.waitForFunction(() => !document.querySelector('.prts-about-update').hasAttribute('aria-busy'));
  assert.equal(await button.textContent(), '检查脚本更新');
  await button.click();
  await page.evaluate(() => window.updateRequests.at(-1).onload({ status: 200, responseText: JSON.stringify({
    schemaVersion: 1, releases: [{ version: GM_info.script.version, level: 'normal', notes: '当前版本' }]
  }) }));
  await page.getByText('当前已是最新正式版', { exact: true }).waitFor();
  await page.waitForFunction(() => !document.querySelector('.prts-about-update').hasAttribute('aria-busy'));
  await button.click();
  await page.evaluate(() => window.updateRequests.at(-1).onload({ status: 200, responseText: JSON.stringify({
    schemaVersion: 1, releases: [{ version: '99.0.0', level: 'normal', notes: '回归测试更新' }]
  }) }));
  await page.locator('#prts-modal').waitFor();
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('.prts-about-update').hasAttribute('aria-busy'));
  assert.equal(await button.evaluate(el => el === document.activeElement), true, 'closing update dialog returns focus to the available button');
  assert.equal(await button.getAttribute('aria-disabled'), null);
  report.checks.push(`${theme}: pending manual check joins background download, immediate progress, no repeated downloads, failure/retry/latest/new version, dialog close focus, 320/375/1440px`);
}

async function main() {
  fs.mkdirSync(output, { recursive: true });
  const browser = await chromium.launch({ headless: true, ...(process.env.BROWSER_PATH ? { executablePath: process.env.BROWSER_PATH } : {}) });
  try {
    for (const theme of ['light', 'dark', 'high-contrast']) {
      console.log(`${theme}: ${updatesOnly ? 'update feedback' : 'settings interaction and save recovery'}`);
      const context = await browser.newContext({ viewport: { width: 375, height: 812 }, locale: 'zh-CN', hasTouch: true });
      await context.addInitScript(({ theme, script, resources, updatesOnly }) => {
        localStorage.setItem('theme', JSON.stringify(theme));
        localStorage.setItem('zoot-plus-lang', JSON.stringify('cn'));
        localStorage.setItem('zoot-plus-last-noticed', String(Date.now()));
        window.GM_getValue = (key, fallback) => key === 'prts_plus_resources_v1'
          ? JSON.stringify({ checkedAt: Date.now(), data: resources })
          : sessionStorage.getItem(key) ?? (key === 'prts_plus_user_ops_1' ? JSON.stringify(['芬', '克洛丝']) : undefined) ?? (key === 'prts_plus_settings'
            ? JSON.stringify({ activityShortcuts: false, autoLoadMore: false, markFollowedAuthors: false, filterMode: 'NONE', displayMode: 'GRAY', trainingCheck: false, floatingPosition: { top: '40%', isRight: true } }) : fallback);
        window.GM_setValue = (key, value) => {
          if ((window.failSettingsSave && key === 'prts_plus_settings') || window.failRestoreKey === key) throw new Error('Simulated settings storage failure');
          if (key === 'prts_plus_settings') window.settingsWrites = (window.settingsWrites || 0) + 1;
          sessionStorage.setItem(key, value);
        };
        window.GM_addStyle = css => { const style = document.createElement('style'); style.textContent = css; (document.head || document.documentElement).append(style); };
        window.GM_addValueChangeListener = () => 0;
        window.GM_removeValueChangeListener = () => {};
        window.GM_info = { script: { version: script.match(/^\/\/\s*@version\s+(\S+)/m)[1] } };
        window.updateRequests = [];
        window.GM_xmlhttpRequest = options => {
          if (updatesOnly && options.url.endsWith('/update.json')) window.updateRequests.push(options);
          else queueMicrotask(() => options.onerror?.({}));
          return { abort() {} };
        };
        document.addEventListener('DOMContentLoaded', () => eval(script), { once: true });
      }, { theme, script, resources, updatesOnly });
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
      if (updatesOnly) {
        await checkUpdateFeedback(page, theme);
        await context.close();
        continue;
      }
      await page.locator('.bp6-card').first().waitFor();
      await checkFiltersAndDragging(page, context, theme, saved, failSave);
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
      for (const id of ['#btn-support', '#btn-training', '#btn-setting']) await page.locator(id).click();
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
      assert.equal(await saved('filterMode'), 'NONE');
      assert.equal(await saved('trainingCheck'), false);
      assert.equal(await saved('displayMode'), 'GRAY');
      assert.deepEqual(await saved('floatingPosition'), JSON.parse(fs.readFileSync(backup, 'utf8')).preferences.floatingPosition);
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('#prts-settings-page-button').evaluate(el => el === document.activeElement), true);
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('.prts-float-btn').evaluate(el => el === document.activeElement), true);
      assert.equal(await page.locator('.prts-float-btn').getAttribute('aria-expanded'), 'false');
      report.checks.push(`${theme}: label touch/click, Space/Tab/Escape, default/on/off, failed enable/disable/choice, retry, periodic sync, reload, real backup export/restore, 320/375/1440px`);
      await checkCompositionInput(page, theme);
      await checkBackupFailure(page, theme);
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
