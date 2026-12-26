import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const origin = 'http://duty.invalid';
const www = new URL('../../src/BackupMonitor.Api/wwwroot/', import.meta.url);
const groups = ['criticalAlerts', 'missedBackups', 'problematicTasks',
  'readyRestores', 'pendingApprovalClients', 'recentAutoEnrollments'];
const id = n => '10000000-0000-4000-8000-' + String(n).padStart(12, '0');
const now = '2026-12-01T09:00:00Z';
const alert = (n, status = 'open') => ({
  id: id(n), title: '仓库告警 ' + n, message: '虚构值班样本', status, category: 'disk_space_low',
  level: 'critical', clientHostname: '模拟主机', firstOccurredAt: now, lastOccurredAt: now,
  occurrenceCount: 2, assignedTo: id(999), assignedToName: '值班员', isSilenced: false
});
const row = (page, n) => page.locator('[data-row-key="' + id(n) + '"]');
const detail = (page, n) => page.locator('[data-action="detail"][data-id="' + id(n) + '"]');
const next = page => page.locator('.pager [data-page-delta="1"]').click();
const focused = locator => locator.evaluate(el => document.activeElement === el);

// Exercise real modules, routing and keyboard handlers. Only the HTTP boundary is simulated.
async function duty(t, routeName, { alerts = [alert(1)], todo = {}, readonly = false, clock = false,
  faults = {} } = {}) {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(4000);
  const errors = [], writes = [], queries = [];
  page.on('pageerror', error => errors.push(error.message));
  t.after(async () => {
    await browser.close();
    assert.deepEqual(errors, []);
  });
  const permissions = ['tasks.read', 'clients.read', 'alerts.read'];
  if (!readonly) permissions.push('alerts.handle');
  const summary = Object.fromEntries(groups.map(key =>
    [key, { items: todo[key] || [], count: todo[key]?.length || 0 }]));
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith('/api/')) {
      const file = new URL(url.pathname.slice(1) || 'index.html', www);
      return file.href.startsWith(www.href) ? route.fulfill({ path: fileURLToPath(file) }) : route.abort();
    }
    const send = data => route.fulfill({ json: { success: true, data } });
    const fail = status => route.fulfill({ status, json: { success: false, error: { message: 'mock-error' } } });
    const path = url.pathname.split('/').slice(4).join('/');
    if (path === 'me') return request.headers().authorization
      ? send({ id: id(999), displayName: '值班员', permissions }) : fail(401);
    if (path === 'refresh') return send({ accessToken: 'fixture' });
    if (path === 'server-identity') return send({ version: '1.0' });
    if (faults[path]) return fail(faults[path]);
    if (path === 'reports/todo-summary') return send(summary);
    const active = a => ['open', 'acknowledged', 'in_progress'].includes(a.status);
    if (path === 'reports/alert-summary') {
      const current = alerts.filter(active);
      const counts = (rows, field) => [...new Set(rows.map(r => r[field]))]
        .map(value => ({ value, count: rows.filter(r => r[field] === value).length }));
      return send({ totalActive: current.length, byLevel: counts(current, 'level'), byStatus: counts(alerts, 'status') });
    }
    if (path === 'alerts') {
      const q = Object.fromEntries(url.searchParams);
      queries.push(q);
      const list = alerts.filter(a => (q.status ? a.status === q.status : active(a))
        && (!q.level || a.level === q.level) && (!q.assignedTo || a.assignedTo === q.assignedTo)
        && (!q.keyword || a.title.includes(q.keyword)));
      const size = +q.pageSize, start = (+q.page - 1) * size;
      const items = list.slice(start, start + size).map(({ recoveredAt, closedAt, handlingNote, acknowledgedByName, ...row }) => row);
      return send({ items, totalCount: list.length, page: +q.page, pageSize: size });
    }
    const [, key, action] = path.split('/');
    const item = alerts.find(a => a.id === key);
    if (request.method() === 'POST') {
      writes.push(path);
      if (!item || readonly) return fail(403);
      if (action === 'acknowledge' && item.status === 'open') {
        item.status = 'acknowledged';
        item.acknowledgedAt = now;
        item.acknowledgedByName = '接手测试员';
      } else if (action === 'close' && active(item)) {
        item.status = 'closed';
        item.handlingNote = request.postDataJSON().note;
      } else if (action === 'assign') {
        item.assignedTo = request.postDataJSON().assignedTo;
        item.assignedToName = item.assignedTo ? '值班员' : null;
      } else return fail(409);
      return send(null);
    }
    return item ? send({ ...item, recoveredAt: item.status === 'recovered' ? now : item.recoveredAt ?? null,
      closedAt: item.status === 'closed' ? now : null }) : fail(404);
  });
  if (clock) await page.clock.install();
  await page.goto(origin + '/#/' + routeName);
  await page.locator('nav a.active[href="#/' + routeName + '"]').waitFor({ state: 'attached' });
  return { page, queries, writes, summary };
}

test('todo groups use server counts, paginate previews and keep the source in place on detail close', async t => {
  const missed = { ...alert(50), category: 'backup_missed' };
  const todo = {
    criticalAlerts: Array.from({ length: 12 }, (_, i) => alert(i + 1)), missedBackups: [missed],
    problematicTasks: [{ id: id(51), name: '预检样本' }], readyRestores: [{ id: id(52), backupSetCode: '合成恢复单', requestedAt: now }],
    pendingApprovalClients: [{ id: id(53), hostname: '待审批', createdAt: now }],
    recentAutoEnrollments: [{ id: id(54), hostname: '已登记', createdAt: now }]
  };
  const { page, summary } = await duty(t, 'todo', { todo, alerts: [missed] });
  const group = page.locator('#f_group');
  await group.selectOption('criticalAlerts');
  const list = page.locator('#todoWrap [data-group="criticalAlerts"] [data-row-key]');
  await list.first().waitFor();
  assert.equal(await list.count(), 10);
  await next(page);
  await row(page, 11).waitFor();
  assert.equal(await list.count(), 2);
  summary.criticalAlerts.count = 37;
  await page.evaluate(() => window.LOADERS.todo());
  assert.match(await page.locator('#todoWrap').innerText(), /37/);
  for (const key of groups.slice(1)) {
    await group.selectOption(key);
    await page.locator('#todoWrap [data-group="' + key + '"] [data-row-key]').first().waitFor();
  }
  await group.selectOption('missedBackups');
  const trigger = detail(page, 50);
  await trigger.click();
  await page.locator('.drawer [data-dclose]').waitFor();
  assert.equal(new URL(page.url()).hash, '#/todo');
  await page.keyboard.press('Escape');
  await page.locator('.drawer').waitFor({ state: 'detached' });
  assert.ok(await focused(trigger));
  assert.equal(await group.inputValue(), 'missedBackups');
  await group.selectOption('');
  assert.equal(await page.locator('#todoWrap [data-row-key]').count(), 10);
});

test('acknowledgement, recovery and manual close remain distinct', async t => {
  const alerts = [alert(1), alert(2, 'acknowledged'), alert(3, 'recovered'), alert(4, 'closed')];
  const { page } = await duty(t, 'alerts', { alerts });
  assert.match(await row(page, 1).innerText(), /待接手/);
  const acknowledged = await row(page, 2).innerText();
  assert.match(acknowledged, /已接手/);
  assert.match(acknowledged, /仍在告警/);
  await page.selectOption('#f_status', 'recovered');
  assert.match(await row(page, 3).innerText(), /已恢复/);
  await page.selectOption('#f_status', 'closed');
  await detail(page, 4).click();
  await page.locator('.drawer .dbody > .alert-evidence').waitFor();
  const text = await page.locator('.drawer').innerText();
  assert.match(text, /无恢复记录/);
  assert.doesNotMatch(text, /已恢复/);
});

test('alerts keep filters, page and action focus through poll, close and browser Back', async t => {
  const alerts = Array.from({ length: 22 }, (_, i) => alert(i + 1));
  const { page, queries } = await duty(t, 'alerts', { alerts, clock: true });
  await page.selectOption('#f_level', 'critical');
  await page.selectOption('#f_status', 'open');
  await page.check('#f_mine');
  await page.fill('#f_keyword', '仓库');
  const submitted = page.waitForResponse(r => new URL(r.url()).searchParams.get('keyword') === '仓库');
  await page.press('#f_keyword', 'Enter');
  await submitted;
  await next(page);
  await row(page, 21).waitFor();
  const q = queries.at(-1);
  assert.deepEqual([q.page, q.pageSize, q.level, q.status, q.assignedTo, q.keyword],
    ['2', '20', 'critical', 'open', id(999), '仓库']);
  const trigger = detail(page, 21);
  await trigger.focus();
  alerts[20].title = '仓库轮询已更新';
  await page.clock.fastForward(16000);
  await row(page, 21).getByText(/轮询已更新/).first().waitFor();
  assert.ok(await focused(trigger));
  for (const back of [false, true, true]) {
    await trigger.press('Enter');
    await page.locator('.drawer [data-dclose]').waitFor();
    assert.equal(new URL(page.url()).hash, '#/alerts/' + id(21));
    if (back) await page.goBack();
    else await page.locator('.drawer [data-dclose]').click();
    await page.locator('.drawer').waitFor({ state: 'detached' });
    assert.equal(new URL(page.url()).hash, '#/alerts');
    assert.ok(await focused(trigger));
    assert.equal(await page.inputValue('#f_keyword'), '仓库');
    assert.ok(await page.isChecked('#f_mine'));
  }
  await page.locator('#view [data-reset]').click();
  await row(page, 1).waitFor();
  assert.equal(await page.inputValue('#f_keyword'), '');
  assert.equal(await page.isChecked('#f_mine'), false);
  assert.equal(await page.inputValue('#f_level'), '');
  assert.equal(await page.inputValue('#f_status'), '');
  for (const key of ['assignedTo', 'keyword', 'level', 'status']) assert.ok(!queries.at(-1)[key]);
});

test('older responses cannot overwrite a new filter or a different page', async t => {
  const { page } = await duty(t, 'alerts', { alerts: [alert(1), alert(2, 'acknowledged')] });
  await row(page, 1).waitFor();
  for (const leave of [false, true]) {
    let release;
    const blocked = new Promise(resolve => { release = resolve; });
    await page.route('**/admin/alerts?*', async route => {
      await blocked;
      await route.fulfill({ json: { success: true, data: { items: [alert(3)], totalCount: 1 } } });
    }, { times: 1 });
    const started = page.waitForRequest('**/admin/alerts?*');
    const refresh = page.evaluate(() => window.LOADERS.alerts());
    await started;
    try {
      if (leave) {
        await page.locator('nav a[href="#/todo"]').click();
        await page.locator('#todoWrap').waitFor();
      } else {
        await page.selectOption('#f_status', 'acknowledged');
        await row(page, 1).waitFor({ state: 'detached' });
      }
    } finally {
      release();
      await refresh;
    }
    assert.equal(await row(page, 3).count(), 0);
    assert.ok(await page.locator(leave ? '#todoWrap' : '#alertRows').isVisible());
    if (!leave) assert.ok(await row(page, 2).isVisible());
  }
});

test('batch acknowledgement sends only open IDs and the refreshed result stays active', async t => {
  const { page, writes } = await duty(t, 'alerts', { alerts: [alert(1), alert(2, 'acknowledged'), alert(3, 'in_progress')] });
  await row(page, 1).waitFor();
  await page.locator('#alertRows [data-selall]').check();
  const batch = page.locator('#view [data-ui-action="batch"]');
  await batch.click();
  if (await page.locator('#overlay [data-ok]').isVisible()) await page.locator('#overlay [data-ok]').click();
  await row(page, 1).getByText(/已接手/).first().waitFor();
  assert.deepEqual(writes, ['alerts/' + id(1) + '/acknowledge']);
  assert.match(await row(page, 1).innerText(), /仍在告警/);
});

test('read-only users can inspect alerts without write or batch controls', async t => {
  const { page, writes } = await duty(t, 'alerts', { readonly: true });
  await detail(page, 1).click();
  await page.locator('.drawer .dbody > .alert-evidence').waitFor();
  assert.equal(await page.locator('#alertRows [data-selall], #alertRows [data-sel], [data-action="ack"], '
    + '[data-action="handle"], [data-action="close"], [data-action="silence"], '
    + '[data-action="assign-me"], [data-action="unassign"]').count(), 0);
  assert.deepEqual(writes, []);
});

for (const routeName of ['todo', 'alerts']) {
  test(routeName + ' first-load failure is retryable and does not claim an empty queue', async t => {
    const key = routeName === 'todo' ? 'reports/todo-summary' : 'alerts';
    const faults = { [key]: 503 };
    const { page } = await duty(t, routeName, { faults, alerts: [] });
    const view = page.locator('#view');
    await view.getByText(/失败|未核实|不可用|未更新|无法/).first().waitFor();
    assert.doesNotMatch(await view.innerText(), /没有待处理事项|没有告警|暂无待办|系统运行正常/);
    delete faults[key];
    await view.locator('[data-refresh]').first().click();
    await view.getByText(/暂无|没有|无活动告警|无待办/).first().waitFor();
    assert.doesNotMatch(await view.innerText(), /系统运行正常|加载失败|未核实/);
  });

  test(routeName + ' keeps the view usable at 390, 1440 and 2560px and mobile navigation is temporary', async t => {
    const sample = { ...alert(1), title: '告警' + 'W'.repeat(100) };
    const { page } = await duty(t, routeName, { alerts: [sample], todo: { criticalAlerts: [sample] } });
    await row(page, 1).waitFor();
    for (const width of [390, 1440, 2560]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      const metrics = await page.evaluate(() => {
        const view = document.querySelector('#view');
        const nav = document.querySelector('.sidebar').getBoundingClientRect();
        const rect = view.getBoundingClientRect();
        return { spill: Math.max(view.scrollWidth - view.clientWidth, document.body.scrollWidth - innerWidth),
          blocked: nav.right > rect.left && nav.bottom > rect.top };
      });
      assert.deepEqual(metrics, { spill: 0, blocked: false }, routeName + ' at ' + width);
      if (width !== 390) continue;
      const menu = page.locator('.duty-layout .topbar-menu');
      await menu.press('Enter');
      assert.ok(await page.locator('.sidebar').isVisible());
      await page.keyboard.press('Escape');
      assert.ok(await focused(menu));
      assert.equal(await page.evaluate(() => localStorage.getItem('bm_sidebar')), null);
    }
  });
}

test('drawer separates responder, owner and manual closure and keeps the nested modal focused', async t => {
  const { page, writes } = await duty(t, 'alerts');
  await detail(page, 1).click();
  const drawer = page.locator('.drawer');
  const command = name => drawer.locator(`[data-action="${name}"]`);
  await command('unassign').click();
  await drawer.getByText('未指派', { exact: true }).waitFor();
  assert.match(await drawer.innerText(), /待接手/);
  await command('ack').click();
  await drawer.getByText(/接手测试员/).waitFor();
  assert.match(await drawer.innerText(), /仍在告警/);
  assert.match(await drawer.innerText(), /未指派/);
  await row(page, 1).getByText('已接手').waitFor();
  assert.match(await row(page, 1).innerText(), /已接手/);
  await command('close').click();
  const cancel = page.locator('#overlay [data-close]');
  assert.ok(await focused(cancel));
  await page.keyboard.press('Shift+Tab');
  assert.ok(await focused(page.locator('#overlay textarea')));
  await page.keyboard.press('Shift+Tab');
  assert.ok(await focused(page.locator('#overlay [data-ok]')));
  await page.evaluate(() => window.LOADERS.alerts());
  await page.keyboard.press('Escape');
  assert.ok(await focused(command('close')));
  await command('close').click();
  await page.fill('#overlay textarea', '现场待复查');
  await page.locator('#overlay [data-ok]').click();
  await drawer.getByText('现场待复查').waitFor();
  await page.locator('#overlay').waitFor({ state: 'detached' });
  assert.match(await drawer.innerText(), /无恢复记录/);
  assert.equal(await row(page, 1).count(), 0);
  assert.deepEqual(writes.map(s => s.split('/').at(-1)), ['assign', 'acknowledge', 'close']);
  await page.keyboard.press('Escape');
  await drawer.waitFor({ state: 'detached' });
  await page.locator('[data-results]:focus').waitFor();
});

test('a closed alert can retain recovery evidence and a new poll can withdraw access', async t => {
  const faults = {};
  const { page } = await duty(t, 'alerts', { alerts: [{ ...alert(2, 'closed'), recoveredAt: now }], faults });
  await page.selectOption('#f_status', 'closed');
  assert.doesNotMatch(await row(page, 2).innerText(), /已恢复/);
  await detail(page, 2).click();
  await page.locator('.drawer .dbody > .alert-evidence').waitFor();
  const text = await page.locator('.drawer').innerText();
  assert.match(text, /已恢复/);
  assert.match(text, /已关闭/);
  faults['alerts/' + id(2)] = 403;
  await page.evaluate(() => window.LOADERS.alerts());
  assert.match(await page.locator('.drawer').innerText(), /无权限/);
  assert.equal(await page.locator('.drawer [data-action]').count(), 0);
});

test('when the last matching item leaves page two, reload the last valid page and discard hidden selections', async t => {
  const alerts = Array.from({ length: 21 }, (_, i) => alert(i + 1));
  const { page, queries } = await duty(t, 'alerts', { alerts });
  await row(page, 1).locator('input').check();
  await next(page);
  await row(page, 21).waitFor();
  assert.equal(await page.locator('[data-ui-action="batch"]').count(), 0);
  alerts.pop();
  await page.evaluate(() => window.LOADERS.alerts());
  assert.equal(queries.at(-1).page, '1');
  assert.ok(await row(page, 1).isVisible());
  assert.equal(await row(page, 1).locator('input').isChecked(), false);
});

test('todo accepts a single alert in place and returns focus when the preview item disappears', async t => {
  const a = alert(7);
  const { page, summary, writes } = await duty(t, 'todo', { alerts: [a], todo: { criticalAlerts: [a] } });
  await page.selectOption('#f_group', 'criticalAlerts');
  const ack = row(page, 7).locator('[data-action="ack"]');
  await ack.waitFor();
  summary.criticalAlerts = { count: 0, items: [] };
  await ack.click();
  await page.locator('[data-results]:focus').waitFor();
  assert.equal(new URL(page.url()).hash, '#/todo');
  assert.equal(await page.inputValue('#f_group'), 'criticalAlerts');
  assert.deepEqual(writes, ['alerts/' + id(7) + '/acknowledge']);
  assert.equal(await row(page, 7).count(), 0);
});

test('a filtered page restores sort and selection after refresh without selecting unseen rows', async t => {
  const { page, queries } = await duty(t, 'alerts', { alerts: [alert(1), alert(2), alert(3, 'in_progress')] });
  await page.locator('[data-filter-value="open"]').click();
  await row(page, 3).waitFor({ state: 'detached' });
  await page.locator('[data-sort-column="lastOccurredAt"]').press('Enter');
  await page.locator('th[aria-sort="ascending"]').waitFor();
  await row(page, 1).locator('input').check();
  await page.evaluate(() => window.LOADERS.alerts());
  const all = page.locator('[data-selall]');
  assert.ok(await all.evaluate(el => el.indeterminate && !el.checked));
  assert.equal(queries.at(-1).sortDescending, 'false');
  assert.equal(queries.at(-1).status, 'open');
  await page.selectOption('#f_status', 'in_progress');
  await row(page, 3).waitFor();
  assert.equal(await page.locator('[data-ui-action="batch"], [data-selall]').count(), 0);
});
