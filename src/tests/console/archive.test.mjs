import { test } from 'node:test';
import assert from 'node:assert/strict';
import { archive, backup, id } from './archive-fixture.mjs';

const action = (p, name, n) => p.locator('[data-action="' + name + '"][data-id="' + id(n) + '"]');
const link = (p, n) => p.locator('#view a[href="#/backups/' + id(n) + '"]');
const row = (p, n) => p.locator('tr[data-row-key="' + id(n) + '"]');
const focused = el => el.evaluate(e => document.activeElement === e);
async function flat(page) {
  await page.click('#f_group');
  await page.locator('#vwrap tbody').first().waitFor();
}

test('failed recheck overrides previous timestamp and size warning, files use verified / failed', async t => {
  const { page } = await archive(t, 'backups/' + id(1));
  await page.locator('tbody').first().waitFor();
  const body = await page.innerText('#view');
  assert.doesNotMatch(body, /可以恢复|已与客户端核对一致/);
  assert.match(body, /复查失败/);
  assert.match(body, /09:52:00/);
  assert.match(body, /华东账套/);
  assert.match(body, /容量低于/);
  assert.match(body, /data\/full.bak.*失败/s);
  assert.match(body, /files\/index.dat.*通过/s);
  assert.equal(await action(page, 'restore', 1).count(), 0);
});

test('same task and unit keep separate versions, active recheck is independent of stored status', async t => {
  const { page } = await archive(t, 'backups');
  await page.locator('.bsgroup>summary').first().click();
  const text = await link(page, 3).locator('xpath=ancestor::tr').innerText();
  assert.match(text, /复查中/);
  assert.match(text, /已入库/);
  assert.equal(await action(page, 'verify', 3).count(), 0);
  assert.match(await row(page, 2).innerText(), /华东账套/);
  assert.match(await row(page, 2).innerText(), /06:30/);
  assert.match(text, /05:30/);
  assert.match(await row(page, 4).innerText(), /隔离/);
  assert.equal(await action(page, 'restore', 4).count(), 0);
  await link(page, 2).click();
  await page.locator('#view a[href="#/backups"]').first().click();
  await link(page, 2).waitFor();
  assert.ok(await focused(link(page, 2)));
});

test('restore distinguishes preparation failure, issuance, download, delivery and target verification', async t => {
  const { page } = await archive(t, 'restores');
  await action(page, 'detail', 101).waitFor();
  const text = await page.innerText('#vwrap');
  assert.match(text, /准备失败/);
  assert.match(text, /1 个文件缺失或哈希不一致/);
  assert.match(await row(page, 102).innerText(), /已签发.*无领取证据/s);
  assert.match(await row(page, 103).innerText(), /待签发/);
  assert.match(await row(page, 105).innerText(), /下载中/);
  assert.match(await row(page, 106).innerText(), /交付完成/);
  assert.doesNotMatch(text, /已恢复|恢复成功|审批通过/);
  await action(page, 'detail', 106).click();
  await page.locator('.drawer.open').getByText('财务演练资料交接').waitFor();
  assert.match(await page.innerText('.drawer.open'), /目标机.*无验证结果/s);
});

test('read-only view does not offer writes or selection', async t => {
  const { page } = await archive(t, 'backups', { permissions: ['backups.read'] });
  await flat(page);
  assert.equal(await page.locator('#vwrap [data-sel],#vwrap [data-action]').count(), 0);
  await link(page, 2).click();
  await page.getByText('保留演练样本').waitFor();
  assert.equal(await action(page, 'restore', 2).count(), 0);
  assert.equal(await action(page, 'unlock', 2).count(), 0);
});

test('reissue names the version, warns about replacement, traps keys and cancels without writing', async t => {
  const { page, state } = await archive(t, 'restores');
  const button = action(page, 'token', 102);
  await button.click();
  assert.match(await page.innerText('.modal'), /BS-310018/);
  assert.match(await page.innerText('.modal'), /旧链接立即失效/);
  assert.ok(await focused(page.locator('.modal [data-close]')));
  await page.keyboard.press('Shift+Tab');
  assert.ok(await focused(page.locator('.modal [data-ok]')));
  await page.keyboard.press('Tab');
  assert.ok(await focused(page.locator('.modal [data-close]')));
  await page.keyboard.press('Escape');
  assert.ok(await focused(button));
  await button.click();
  await page.click('.modal [data-close]');
  assert.ok(await focused(button));
  assert.deepEqual(state.writes, []);
});

test('backup filters, keyword draft, sort, second page and scroll survive a detail round trip', async t => {
  const backups = Array.from({ length: 40 }, (_, i) => backup(i + 1));
  const { page, state } = await archive(t, 'backups', { backups });
  await flat(page);
  await page.fill('#f_kw', ' BS- ');
  await page.getByRole('button', { name: '查询', exact: true }).click();
  await page.getByText(/编号含 BS-/).waitFor();
  await page.click('[data-sort-column="totalBytes"]');
  await page.locator('th[aria-sort="descending"] [data-sort-column="totalBytes"]').waitFor();
  await page.click('[data-page-delta="1"]');
  const target = link(page, 1);
  await target.waitFor();
  await page.fill('#f_kw', '未提交的编号');
  await page.evaluate(() => window.LOADERS.backups());
  assert.ok(await focused(page.locator('#f_kw')));
  await target.focus();
  const top = await page.locator('#view').evaluate(e => e.scrollTop);
  assert.ok(top > 0);
  await target.press('Enter');
  await page.locator('#version h1').waitFor();
  await page.goBack();
  await target.waitFor();
  assert.ok(await focused(target));
  assert.equal(await page.locator('#view').evaluate(e => e.scrollTop), top);
  assert.equal(await page.inputValue('#f_kw'), '未提交的编号');
  const q = state.queries.filter(q => q.path === 'backups').at(-1);
  assert.equal(q.keyword, 'BS-');
  assert.equal(q.sortBy, 'totalBytes');
  assert.equal(q.page, '2');
});

test('recycle preserves grouping preference, lock and irreversible batch confirmations', async t => {
  const { page, state } = await archive(t, 'backups');
  await page.locator('.bsgroup>summary').first().click();
  await row(page, 2).locator('[data-sel]').check();
  assert.ok(await page.locator('[data-batch-index="0"]').isDisabled());
  await page.click('#f_recycle');
  await row(page, 9).locator('[data-sel]').check();
  await page.click('[data-batch-index="2"]');
  await page.fill('[name="typed"]', '2');
  await page.click('.modal [data-ok]');
  await page.getByText(/没有删除任何东西/).waitFor();
  await page.keyboard.press('Escape');
  assert.ok(await focused(page.locator('[data-batch-index="2"]')));
  assert.deepEqual(state.writes, []);
  await page.click('[data-batch-index="2"]');
  await page.fill('[name="typed"]', '1');
  await page.click('.modal [data-ok]');
  await page.locator('.batchbar').waitFor({ state: 'detached' });
  assert.deepEqual(state.writes.map(w => w.path), ['backups/purge-batch']);
  assert.deepEqual(state.writes[0].body.backupSetIds, [id(9)]);
  await page.click('#f_recycle');
  await page.locator('.bsgroup[open] tbody').waitFor();
  assert.equal(await page.locator('[data-sel]:checked').count(), 0);
});

test('detail actions read back the version and isolate a purpose draft by backup id', async t => {
  const { page, state } = await archive(t, 'backups/' + id(2));
  await action(page, 'unlock', 2).click();
  await page.click('.modal [data-ok]');
  await action(page, 'lock', 2).waitFor();
  assert.equal(state.writes[0].path, 'backups/' + id(2) + '/unlock');
  await action(page, 'restore', 2).click();
  await page.fill('textarea', '第二版演练');
  await page.keyboard.press('Escape');
  assert.ok(await focused(action(page, 'restore', 2)));
  await page.click('#view a[href="#/backups"]');
  await page.locator('.bsgroup>summary').first().click();
  await action(page, 'restore', 3).click();
  assert.equal(await page.inputValue('textarea'), '');
  await page.keyboard.press('Escape');
  await action(page, 'restore', 2).click();
  assert.equal(await page.inputValue('textarea'), '第二版演练');
  await page.click('.modal [data-ok]');
  await page.locator('.drawer.open').getByText('第二版演练').waitFor();
  assert.equal(state.writes.length, 2);
  assert.ok(state.writes[1].key);
  assert.deepEqual(state.writes[1].body, { backupSetId: id(2), purpose: '第二版演练', selection: { type: 'full' } });
  assert.ok(page.url().endsWith('#/restores/' + id(150)));
});

test('request to source version and back keeps filter, drawer, keyboard focus and current stage', async t => {
  const { page, state } = await archive(t, 'restores');
  await page.selectOption('#f_status', 'ready');
  await page.getByText(/共 2 条/).waitFor();
  await action(page, 'detail', 102).click();
  const dr = page.locator('.drawer.open');
  await dr.locator('[data-source]').waitFor();
  await page.keyboard.press('Shift+Tab');
  assert.ok(await focused(dr.locator('[data-action="refresh"]')));
  await page.keyboard.press('Tab');
  assert.ok(await focused(dr.locator('[data-dclose]')));
  await dr.locator('[data-source]').click();
  await page.locator('#version h1').getByText('BS-310018').waitFor();
  await page.getByRole('link', { name: '返回恢复请求' }).click();
  await dr.getByText('无领取证据').waitFor();
  assert.equal(await page.inputValue('#f_status'), 'ready');
  await dr.locator('[data-action="token"]').click();
  await page.locator('.modal [data-close]').waitFor();
  await page.keyboard.press('Escape');
  assert.ok(await focused(dr.locator('[data-action="token"]')));
  await page.keyboard.press('Escape');
  await page.waitForURL('**/#/restores');
  await action(page, 'detail', 102).waitFor();
  assert.ok(await focused(action(page, 'detail', 102)));
  assert.deepEqual(state.writes, []);
});

test('stale responses cannot overwrite a new detail or a different filtered list', async t => {
  const { page, state } = await archive(t, 'backups');
  await flat(page);
  let release;
  const hold = new Promise(resolve => { release = resolve; });
  state.wait = (path, q) => path === 'backups/' + id(1) || q.status === 'quarantined' ? hold : null;
  const slow = page.waitForRequest(r => r.url().endsWith('/backups/' + id(1)));
  await link(page, 1).click();
  await slow;
  await page.evaluate(n => { location.hash = '#/backups/' + n; }, id(2));
  await page.getByText('保留演练样本').waitFor();
  const loaded = page.waitForResponse(r => r.url().endsWith('/backups/' + id(1)));
  release();
  await loaded;
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await page.innerText('#version h1'), 'BS-310018');
  await page.click('#view a[href="#/backups"]');
  await link(page, 1).waitFor();
  const slowList = new Promise(resolve => { release = resolve; });
  state.wait = (path, q) => q.status === 'quarantined' ? slowList : null;
  const filtered = page.waitForRequest(r => r.url().includes('status=quarantined'));
  await page.selectOption('#f_status', 'quarantined');
  await filtered;
  await page.selectOption('#f_status', 'verification_failed');
  await page.getByText(/共 1 条/).waitFor();
  const done = page.waitForResponse(r => r.url().includes('status=quarantined'));
  release();
  await done;
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await link(page, 4).count(), 0);
  assert.ok(await link(page, 1).isVisible());
});


for (const width of [1440, 2560]) {
  test('last row menu is reachable and restores focus with long labels at ' + width, async t => {
    const backups = Array.from({ length: 20 }, (_, i) => backup(i + 1));
    backups[0].taskName = '财务账套夜间备份'.repeat(12);
    backups[0].businessUnitName = 'UNIT'.repeat(28);
    const { page, state } = await archive(t, 'backups', { width });
    state.backups = backups;
    await flat(page);
    const menu = row(page, 20).locator('summary');
    await menu.scrollIntoViewIfNeeded();
    await menu.click();
    assert.ok(await page.evaluate(() => {
      const top = document.querySelector('#view').getBoundingClientRect().top;
      const head = document.querySelector('#vwrap thead').getBoundingClientRect().top;
      const pinned = document.querySelector('#vwrap th').getBoundingClientRect().top;
      return Math.abs(pinned - Math.max(top, head)) <= 1;
    }));
    const pop = row(page, 20).locator('.act-menu-pop');
    await pop.waitFor();
    assert.ok(await pop.evaluate(el => {
      const { top, right, bottom } = el.getBoundingClientRect();
      return top >= 0 && right <= innerWidth && bottom <= innerHeight && [...el.children].every(b => {
        const r = b.getBoundingClientRect();
        return b.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
      });
    }));
    await action(page, 'recycle', 20).click();
    assert.match(await page.innerText('.modal'), /BS-310000/);
    await page.keyboard.press('Escape');
    assert.ok(await focused(menu));
    await menu.press('Enter');
    await pop.waitFor();
    await page.keyboard.press('Escape');
    assert.ok(await focused(menu));
    assert.deepEqual(state.writes, []);
    assert.ok(await page.evaluate(() => [...document.querySelectorAll('body,#view,td,th')]
      .every(el => el.scrollWidth <= el.clientWidth + 1)));
  });
}

test('errors remove stale actions, zero differs from unknown and empty, filter reset works', async t => {
  const { page, state } = await archive(t, 'backups', { clock: true, backups: [
    { ...backup(1), totalBytes: 0 }, { ...backup(2, 'other'), totalBytes: null, backupBusinessTime: null }
  ] });
  await flat(page);
  assert.match(await row(page, 1).innerText(), /0 B/);
  assert.match(await row(page, 2).innerText(), /状态未知/);
  assert.doesNotMatch(await row(page, 2).innerText(), /0 B/);
  await page.clock.fastForward(61000);
  assert.match(await page.innerText('[data-read]'), /过旧/);
  state.faults.backups = 500;
  await page.evaluate(() => window.LOADERS.backups());
  assert.match(await page.innerText('#vwrap'), /加载失败.*旧数据/);
  assert.equal(await page.locator('#vwrap [data-action]').count(), 0);
  state.faults.backups = 403;
  await page.evaluate(() => window.LOADERS.backups());
  assert.match(await page.innerText('#vwrap'), /无权限/);
  delete state.faults.backups;
  await page.click('[data-retry]');
  await link(page, 2).waitFor();
  await page.fill('#f_kw', 'absent');
  await page.press('#f_kw', 'Enter');
  await page.click('[data-clearfilter]');
  await link(page, 1).waitFor();
  assert.equal(await page.inputValue('#f_kw'), '');
  state.backups = [];
  await page.evaluate(() => window.LOADERS.backups());
  assert.match(await page.innerText('#vwrap'), /暂无备份集/);
});

test('unknown file result and timestamp stay unknown, recheck and recycle refresh the same detail', async t => {
  const { page, state } = await archive(t, 'backups/' + id(5), { details: {
    [id(5)]: { verifiedAt: null, files: [{ relativePath: 'a', sizeBytes: 0, verificationStatus: null }] }
  } });
  await page.locator('#version tbody').waitFor();
  assert.match(await page.innerText('#version'), /结果未知/);
  assert.doesNotMatch(await page.innerText('#version'), /一致|全部通过/);
  await action(page, 'verify', 5).click();
  await page.click('.modal [data-ok]');
  await page.locator('#version').getByText('复查中').waitFor();
  assert.equal(await action(page, 'verify', 5).count(), 0);
  assert.equal(state.writes[0].path, 'backups/' + id(5) + '/verify');
  await page.evaluate(n => { location.hash = '#/backups/' + n; }, id(9));
  await action(page, 'restore-recycled', 9).click();
  await page.click('.modal [data-ok]');
  await action(page, 'restore', 9).waitFor();
  assert.equal(state.writes[1].path, 'backups/' + id(9) + '/restore-from-recycle-bin');
});

test('polling keeps a request drawer in sync and does not steal focus on error or refresh', async t => {
  const { page, state } = await archive(t, 'restores', { clock: true });
  await action(page, 'detail', 104).click();
  const dr = page.locator('.drawer.open');
  await dr.getByText('0 个等待项').waitFor();
  await dr.locator('[data-action="refresh"]').focus();
  state.requests[3].status = 'ready';
  await page.clock.fastForward(5500);
  await dr.getByText('待签发').waitFor();
  assert.ok(await focused(dr.locator('[data-action="refresh"]')));
  state.faults['restore-requests/' + id(104)] = 403;
  await page.evaluate(() => window.LOADERS.restores());
  assert.match(await dr.innerText(), /无权限/);
  assert.equal(await dr.locator('[data-action="token"]').count(), 0);
  await page.keyboard.press('Escape');
  await page.waitForURL('**/#/restores');
  await page.locator('.drawer').waitFor({ state: 'detached' });
  await page.focus('#f_status');
  await page.evaluate(() => window.LOADERS.restores());
  assert.ok(await focused(page.locator('#f_status')));
});

test('issuance and explicit copy / download never place the credential in DOM, storage, console or history', async t => {
  const { page, state } = await archive(t, 'restores');
  const messages = [];
  page.on('console', message => messages.push(message.text()));
  const cdp = await page.context().newCDPSession(page);
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => { window.copied = text; } } });
    window.showSaveFilePicker = async () => ({ createWritable: async () => new WritableStream({
      write: data => { window.saved = data.byteLength; }
    }) });
  });
  await page.route('**/api/v1/downloads/**', route => route.fulfill({ body: 'fixture' }));
  await action(page, 'token', 103).click();
  await page.click('.modal [data-ok]');
  await page.locator('.modal .dl-row').first().waitFor();
  assert.deepEqual(state.writes.map(w => w.path), ['restore-requests/' + id(103) + '/download-token']);
  const clean = async () => {
    const history = await cdp.send('Page.getNavigationHistory');
    const locations = await page.evaluate(() => [document.documentElement.outerHTML, localStorage, sessionStorage, location.href]);
    assert.ok(!JSON.stringify([history, locations, messages]).includes(id(777)));
  };
  await clean();
  await page.click('[data-zip] [data-copy]');
  assert.ok(await page.evaluate(token => window.copied.endsWith(token), id(777)));
  await page.click('.modal [data-all]');
  assert.ok(await page.evaluate(() => window.copied.split('\n').length === 2 && window.copied.includes('data%2Ffull.bak')));
  await page.click('.modal [data-zip] [data-save]');
  await page.waitForFunction(() => window.saved === 7);
  await page.keyboard.press('Escape');
  await clean();
  assert.ok(await focused(action(page, 'token', 103)));
  assert.match(await row(page, 103).innerText(), /已签发/);
});

test('expired link differs from expired request, and changing status blocks a stale issuance', async t => {
  const { page, state } = await archive(t, 'restores');
  await row(page, 102).waitFor();
  state.requests[1].downloadExpiresAt = '2026-12-25T00:00:00Z';
  state.requests[4].downloadedBytes = null;
  await page.evaluate(() => window.LOADERS.restores());
  assert.match(await row(page, 102).innerText(), /链接已过期/);
  assert.match(await row(page, 105).innerText(), /累计 未知/);
  assert.match(await row(page, 107).innerText(), /请求已过期/);
  assert.equal(await action(page, 'token', 107).count(), 0);
  state.requests[1].status = 'completed';
  await action(page, 'token', 102).click();
  await row(page, 102).getByText('交付完成').waitFor();
  assert.equal(await page.locator('.modal').count(), 0);
  assert.deepEqual(state.writes, []);
});

test('version links only its own requests and can return from a direct drawer to the same link', async t => {
  const { page, state } = await archive(t, 'backups/' + id(2));
  const recent = page.locator('#archive-recent');
  const request = recent.locator('a[href="#/restores/' + id(106) + '"]');
  await request.waitFor();
  assert.equal(await recent.locator('a').count(), 2);
  assert.equal(state.queries.find(q => q.path === 'restore-requests').backupSetId, id(2));
  await request.click();
  await page.locator('.drawer.open').getByText('财务演练资料交接').waitFor();
  await page.goBack();
  await request.waitFor();
  assert.ok(await focused(request));
  state.faults['restore-requests'] = 403;
  await page.evaluate(() => window.LOADERS.backups());
  assert.match(await recent.innerText(), /无权限/);
  assert.equal(await recent.locator('a').count(), 0);
  assert.ok(await action(page, 'restore', 2).isVisible());
});

test('todo invokes recovery confirmation without entering restore list or posting on cancel', async t => {
  const { page, state } = await archive(t, 'todo');
  const button = action(page, 'token', 102);
  await button.click();
  await page.locator('.modal [data-ok]').waitFor();
  assert.match(await page.innerText('.modal'), /BS-310018.*旧链接立即失效/);
  await page.keyboard.press('Escape');
  await page.locator('[data-refresh][aria-busy]').waitFor({ state: 'detached' });
  assert.ok(await focused(button));
  assert.deepEqual(state.writes, []);
});

test('a new expiry while confirmation is open requires a fresh decision', async t => {
  const { page, state } = await archive(t, 'restores');
  await action(page, 'token', 103).click();
  await page.locator('.modal [data-ok]').waitFor();
  state.requests[2].downloadExpiresAt = state.requests[1].downloadExpiresAt;
  await page.click('.modal [data-ok]');
  await row(page, 103).getByText('已签发').waitFor();
  assert.deepEqual(state.writes, []);
});

test('preference changes persist and unavailable version lookup does not expose unrelated requests', async t => {
  const { page, state } = await archive(t, 'backups');
  await page.evaluate(() => { window.App.toggleTheme(); window.App.toggleDensity(); });
  await page.reload();
  await page.locator('.bsgroup>summary').first().waitFor();
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
  assert.equal(await page.locator('html').getAttribute('data-density'), 'comfortable');
  state.faults['backups/' + id(1)] = 403;
  await page.locator('.bsgroup>summary').first().click();
  await link(page, 1).click();
  await page.locator('#version [data-retry]').waitFor();
  assert.match(await page.innerText('#version'), /无权限/);
  assert.equal(await page.locator('#version [data-action],#archive-recent a').count(), 0);
  assert.ok(!state.queries.some(q => q.path === 'restore-requests'));
});
