import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const origin = 'http://console.invalid';
const www = new URL('../../src/BackupMonitor.Api/wwwroot/', import.meta.url);
const sections = ['pendingApprovalClients', 'recentAutoEnrollments', 'problematicTasks',
  'missedBackups', 'readyRestores', 'criticalAlerts'];
const GiB = 1024 ** 3;

// Only the actual console modules run. No server, real account or network needed.
async function overview(t, { data = {}, faults = {}, colorScheme = 'light', clock = false } = {}) {
  const browser = await chromium.launch();
  const page = await browser.newPage({ colorScheme, viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  t.after(async () => {
    await browser.close();
    assert.deepEqual(errors, []);
  });
  const responses = {
    'me': { displayName: '测试值班员', permissions: ['clients.read', 'tasks.read', 'alerts.read', 'backups.read'] }, 'refresh': { accessToken: 'fixture' },
    'server-identity': { version: '1.0' },
    'client-summary': { totalClients: 2, byStatus: [{ value: 'online', count: 2 }] },
    'task-summary': {
      totalTasks: 1, lastSuccessfulUploadAt: '2026-12-01T01:00:00Z', dates: [], matrix: [],
      capacity: { diskTotalBytes: 1000 * GiB, diskFreeBytes: 500 * GiB, repositoryBytes: 50 * GiB }
    },
    'backup-summary': { totalBytes: 51 * GiB, dailyUploads: [] },
    'todo-summary': Object.fromEntries(sections.map(key => [key, { count: 0, items: [] }])),
    'resource-overview': [], active: [],
    'config-backup/status': { latestExportedAt: '2026-12-01T01:00:00Z', ageDays: 0, overdue: false, overdueDays: 7 },
    'notification-settings/status': { configured: true },
    ...data
  };
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith('/api/')) {
      const file = new URL(url.pathname.slice(1) || 'index.html', www);
      if (!file.href.startsWith(www.href)) return route.abort();
      return route.fulfill({ path: fileURLToPath(file) });
    }
    const key = Object.keys(responses).find(k => url.pathname.endsWith('/' + k));
    const failure = key === 'me' && !route.request().headers().authorization ? { status: 401 } : faults[key];
    if (failure) return route.fulfill({ status: failure.status,
      json: { success: false, error: { code: failure.code, message: 'fixture-private-error' } } });
    return route.fulfill({ json: { success: true, data: responses[key] } });
  });
  if (clock) await page.clock.install();
  await page.goto(origin + '/#/overview');
  await page.waitForSelector('.dashboard-statusbar', { timeout: 5000 });
  return { page, responses, faults, refresh: () => page.evaluate(() => window.LOADERS.overview()) };
}

test('console boot, session refresh and manual theme selection', async t => {
  const { page } = await overview(t);
  assert.match(await page.locator('#view').innerText(), /2 台在线/);
  const theme = () => page.locator('html').getAttribute('data-theme');
  assert.equal(await theme(), 'light');
  await page.locator('#themeBtn').click();
  assert.equal(await theme(), 'dark');
  await page.reload();
  await page.waitForSelector('.dashboard-statusbar');
  assert.equal(await theme(), 'dark');
});

test('empty installation, known zero and unconfigured channels are distinct', async t => {
  const { page, responses, refresh } = await overview(t, { colorScheme: 'dark' });
  const title = () => page.locator('.dashboard-statusbar').innerText();
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'light');
  assert.match(await title(), /暂无已知待办/);
  responses['client-summary'] = { totalClients: 0, byStatus: [] };
  responses['task-summary'].totalTasks = 0;
  responses['task-summary'].lastSuccessfulUploadAt = null;
  responses['notification-settings/status'].configured = false;
  responses['config-backup/status'] = { latestExportedAt: null, overdue: true, overdueDays: 7 };
  await refresh();
  assert.match(await title(), /尚无监控对象/);
  assert.match(await title(), /通知渠道未配置/);
  assert.match(await title(), /未检测到配置包/);
  assert.doesNotMatch(await title(), /一切正常|✓/);
});

test('missing sources are named and cannot masquerade as empty data', async t => {
  const { page, faults, responses, refresh } = await overview(t, { faults: {
    'resource-overview': { status: 503 }, active: { status: 500 },
    'config-backup/status': { status: 403 }, 'notification-settings/status': { status: 502 }
  } });
  const view = page.locator('#view');
  const title = () => page.locator('.dashboard-statusbar').innerText();
  assert.match(await title(), /4 个来源未核实/);
  assert.doesNotMatch(await view.innerText(), /一切正常|还没有客户端上报|fixture-private/);
  for (const text of ['正在传输', '通知渠道', '客户端资源', '配置备份', '无权限', '暂不可用'])
    assert.ok((await view.innerText()).includes(text), text);
  for (const key of Object.keys(faults)) delete faults[key];
  faults['config-backup/status'] = { status: 400, code: 'NOT_SUPPORTED' };
  responses['todo-summary'].missedBackups = { count: 2, items: [{ title: '测试任务' }] };
  await page.locator('[data-retry-sources]').click();
  await page.getByText(/不适用/).first().waitFor({ timeout: 4000 });
  assert.doesNotMatch(await title(), /未核实/);
  await refresh();
  assert.match(await title(), /2 项需要关注/);
  assert.match(await view.innerText(), /测试任务/);
});

test('stale evidence keeps its timestamp, permission loss clears visible details, recovery replaces them', async t => {
  const { page, responses, faults, refresh } = await overview(t);
  responses['todo-summary'].problematicTasks = { count: 1, items: [{ name: '上轮任务' }] };
  await refresh();
  const time = () => page.locator('[data-source="todo"] time').getAttribute('datetime', { timeout: 2000 });
  const previous = await time();
  faults['todo-summary'] = { status: 503 };
  await refresh();
  assert.equal(await time(), previous);
  assert.match(await page.locator('.dashboard-statusbar').innerText(), /待办未核实/);
  assert.match(await page.locator('#view').innerText(), /上轮任务/);
  faults['todo-summary'] = { status: 403 };
  await refresh();
  assert.doesNotMatch(await page.locator('#view').innerText(), /上轮任务|没有待处理事项/);
  delete faults['todo-summary'];
  responses['todo-summary'].problematicTasks = { count: 0, items: [] };
  await refresh();
  assert.match(await page.locator('.dashboard-statusbar').innerText(), /暂无已知待办/);
  assert.notEqual(await time(), previous);
});

test('first load can retry core failures and malformed success is unknown', async t => {
  const { page, faults, responses, refresh } = await overview(t, { faults: {
    'task-summary': { status: 503 }, 'todo-summary': { status: 503 }
  } });
  const title = () => page.locator('.dashboard-statusbar').innerText();
  assert.match(await title(), /待办未核实/);
  assert.doesNotMatch(await page.locator('#view').innerText(), /没有待处理事项|0 个备份任务|尚无成功入库/);
  delete faults['task-summary'];
  delete faults['todo-summary'];
  responses['todo-summary'] = {};
  await refresh();
  assert.match(await title(), /待办未核实/);
  assert.match(await title(), /1 个备份任务/);
});

test('elapsed time marks cached results as expired even when polling is delayed', async t => {
  const { page, refresh } = await overview(t);
  await page.evaluate(() => {
    clearTimeout(window.App.timer);
    const utc = Date.now();
    Date.now = () => utc + 61000;
  });
  await page.locator('.status-warning').waitFor({ timeout: 3000 });
  assert.match(await page.locator('#view').innerText(), /数据过期/);
  assert.match(await page.locator('.dashboard-statusbar').innerText(), /待办未核实/);
  await refresh();
  assert.match(await page.locator('.dashboard-statusbar').innerText(), /暂无已知待办/);
});

test('an outstanding overview response cannot overwrite a different view', async t => {
  const { page, refresh } = await overview(t);
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  await page.route('**/reports/task-summary', async route => {
    await pending;
    await route.fulfill({ status: 503, json: {} });
  });
  const request = page.waitForRequest('**/reports/task-summary');
  const update = refresh();
  await request;
  await page.evaluate(() => { location.hash = '#/todo'; });
  await page.locator('nav a.active[href="#/todo"]').waitFor({ timeout: 5000 });
  release();
  await update;
  assert.equal(await page.locator('.dashboard-statusbar').count(), 0);
});

test('disk utilization is independent of the sum of available backups', async t => {
  const { page, responses, refresh } = await overview(t);
  const task = responses['task-summary'];
  const card = page.locator('.capacity-card');
  for (const [free, used] of [[10, 99], [20, 98], [0, 100], [1000, 0]]) {
    task.capacity.diskFreeBytes = free * GiB;
    await refresh();
    const meter = card.getByRole('meter');
    assert.equal(await meter.count(), 1);
    assert.equal(await meter.getAttribute('aria-valuenow'), String(used));
    assert.equal(await meter.locator('span').evaluate(el => el.style.width), used + '%');
    const text = await card.innerText();
    const usedBytes = free === 1000 ? '0 B' : (1000 - free) + ' GiB';
    assert.ok(text.includes('已用 ' + usedBytes + ' / 1000 GiB'), text);
    assert.ok(text.includes('剩余 ' + (free ? free + ' GiB' : '0 B')));
    assert.match(text, /逻辑总量.*50 GiB/);
    assert.ok(await card.locator('time').count());
    assert.equal((await page.locator('.dashboard-statusbar').innerText()).includes('空间紧张'), used >= 98);
  }
  task.capacity.repositoryBytes = 1200 * GiB;
  task.capacity.diskFreeBytes = 400 * GiB;
  await refresh();
  assert.equal(await card.getByRole('meter').getAttribute('aria-valuenow'), '60');
  assert.match(await card.innerText(), /逻辑总量/);
});

test('missing and invalid capacity never look like an empty or full volume', async t => {
  const { page, responses, refresh } = await overview(t);
  const task = responses['task-summary'];
  const card = page.locator('.capacity-card');
  for (const capacity of [null, {}, { diskTotalBytes: 0, diskFreeBytes: 0 },
    { diskTotalBytes: 100 }, { diskTotalBytes: 100, diskFreeBytes: -1 },
    { diskTotalBytes: 100, diskFreeBytes: 101 }, { diskTotalBytes: 100, diskFreeBytes: null }]) {
    task.capacity = capacity;
    await refresh();
    assert.equal(await card.getByRole('meter').count(), 0);
    assert.equal(await card.count(), 0);
    assert.match(await page.locator('.dashboard-statusbar').innerText(), /磁盘容量未知/);
    assert.doesNotMatch(await page.locator('#view').innerText(), /%|51 GiB|NaN|写满/);
  }
});

test('capacity timestamp belongs to the measurement, including on a failed retry', async t => {
  const { page, responses, faults, refresh } = await overview(t);
  const measured = new Date(Date.now() - 10000).toISOString();
  responses['task-summary'].capacity.measuredAt = measured;
  await refresh();
  const card = page.locator('.capacity-card');
  assert.equal(await card.locator('time').count(), 1);
  assert.equal(await card.locator('time').getAttribute('datetime'), measured);
  faults['task-summary'] = { status: 500 };
  await refresh();
  assert.equal(await card.count(), 0);
  assert.equal(await page.locator('.source-history time').getAttribute('datetime'), measured);
  assert.match(await page.locator('#view').innerText(), /历史数据/);
});

test('absent measurements withdraw their panels without erasing real zeroes or adding a success mark', async t => {
  const { page, responses, refresh } = await overview(t);
  const view = page.locator('#view');
  assert.equal(await view.locator('[data-panel="queue"], [data-panel="resources"], [data-panel="transfers"], [data-panel="trend"], [data-panel="matrix"]').count(), 0);
  assert.doesNotMatch(await view.innerText(), /✓|还没有客户端上报|没有入库记录/);
  responses['resource-overview'] = [{ id: 'a', hostname: '测试客户端', memoryTotalBytes: 16 * GiB, memoryAvailableBytes: null }];
  await refresh();
  assert.equal(await view.locator('[data-panel="resources"]').count(), 0);
  responses['resource-overview'][0].cpuPercent = 0;
  await refresh();
  const resources = view.locator('[data-panel="resources"]');
  assert.match(await resources.textContent({ timeout: 1800 }), /0%/);
  assert.doesNotMatch(await resources.textContent(), /16\.00 GB|无源盘|100%/);
});

for (const width of [390, 1440, 2560]) {
  test(`overview priority, viewport and navigation at ${width}px`, async t => {
    const { page, responses, refresh } = await overview(t);
    await page.setViewportSize({ width, height: width === 390 ? 844 : width === 1440 ? 900 : 1440 });
    responses['todo-summary'].pendingApprovalClients = { count: 1, items: [{ hostname: '待审批' }] };
    responses['todo-summary'].criticalAlerts = { count: 1, items: [{ id: 'urgent', title: '严重异常' + 'Z'.repeat(100) }] };
    responses['todo-summary'].missedBackups = { count: 1, items: [{ taskId: 'late', taskName: '已超窗' }] };
    responses.active = [{ id: 'a', taskName: '定时任务', hostname: '主机', status: 'verifying', percent: 100 }];
    await refresh();
    const rows = page.locator('[data-panel="queue"] .overview-action');
    assert.equal(await rows.count(), 3);
    assert.equal(await rows.first().getAttribute('href'), '#/alerts/urgent');
    assert.equal(await rows.nth(1).getAttribute('href'), '#/tasks/late');
    assert.match(await page.locator('[data-panel="transfers"]').innerText(), /校验中/);
    const m = await page.evaluate(() => {
      const bounds = selector => document.querySelector(selector).getBoundingClientRect();
      const view = document.querySelector('#view');
      const first = bounds('.overview-action');
      const hit = document.elementFromPoint(first.x + 10, first.y + 10);
      return { overlap: bounds('.sidebar').right - bounds('#view').left,
        hit: !!hit?.closest('.overview-action'), cut: first.bottom > innerHeight,
        spill: Math.max(view.scrollWidth - view.clientWidth, document.body.scrollWidth - innerWidth),
        cols: new Set([...view.querySelectorAll('.overview-primary > section')].map(el => el.offsetLeft)).size };
    });
    assert.ok(m.overlap <= 0 && m.hit && !m.cut && m.spill === 0, JSON.stringify(m));
    assert.equal(m.cols, width === 390 ? 1 : width === 1440 ? 2 : 3);
    if (width === 390) {
      const menu = page.locator('.topbar-menu');
      await menu.focus();
      await page.keyboard.press('Enter');
      assert.ok(await page.locator('.sidebar').isVisible());
      assert.ok(await page.evaluate(() => document.querySelector('.sidebar').getBoundingClientRect().bottom <= document.querySelector('#view').getBoundingClientRect().top));
      await page.keyboard.press('Escape');
      assert.ok(await menu.evaluate(el => document.activeElement === el));
      assert.equal(await page.evaluate(() => localStorage.getItem('bm_sidebar')), null);
    }
  });
}

test('keyboard refresh preserves a focused item, open groups and retry fallback', async t => {
  const { page, responses, faults, refresh } = await overview(t);
  const sources = page.locator('.dashboard-sources summary');
  await sources.focus();
  await page.keyboard.press('Enter');
  assert.equal(await page.locator('.dashboard-sources').evaluate(el => el.open), true);
  responses['todo-summary'].criticalAlerts = { count: 1, items: [{ id: 'first', title: '第一个对象' }] };
  await refresh();
  const item = page.locator('a[href="#/alerts/first"]');
  await item.focus({ timeout: 1800 });
  responses['todo-summary'].criticalAlerts.items.unshift({ id: 'second', title: '新的对象' });
  responses['todo-summary'].criticalAlerts.count++;
  await refresh();
  assert.ok(await item.evaluate(el => document.activeElement === el));
  assert.equal(await page.locator('.dashboard-sources').evaluate(el => el.open), true);
  faults['todo-summary'] = { status: 500 };
  await refresh();
  assert.equal(await item.count(), 0);
  assert.ok(await page.evaluate(() => document.activeElement !== document.body));
  const retry = page.locator('[data-retry-sources]');
  await retry.focus();
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.activeElement.matches('[data-retry-sources]:not([aria-busy=true])'), null, { timeout: 2500 });
  delete faults['todo-summary'];
  await page.keyboard.press('Enter');
  await retry.waitFor({ state: 'detached', timeout: 3500 });
  assert.ok(await sources.evaluate(el => document.activeElement === el));
});

test('overview confirmation keeps keyboard focus even during a refresh and returns it on close', async t => {
  const { page, refresh } = await overview(t);
  for (const confirm of [false, true]) {
    const trigger = page.locator(confirm ? '[data-refresh-overview]' : '#themeBtn');
    await trigger.focus();
    await page.evaluate(async () => {
      const { confirmModal } = await import('/js/ui.js');
      window.answer = confirmModal('确认测试，不执行写入');
    });
    const dialog = page.getByRole('dialog', { name: '请确认' });
    assert.equal(await dialog.count(), 1);
    const focused = () => page.evaluate(() => document.activeElement.hasAttribute('data-close'));
    assert.ok(await focused());
    await refresh();
    assert.ok(await focused());
    await page.keyboard.press('Shift+Tab');
    assert.ok(await page.evaluate(() => document.activeElement.hasAttribute('data-ok')));
    await page.keyboard.press('Tab');
    assert.ok(await focused());
    if (confirm) await page.keyboard.press('Tab');
    await page.keyboard.press(confirm ? 'Enter' : 'Escape');
    await dialog.waitFor({ state: 'detached', timeout: 2000 });
    assert.equal(await page.evaluate(() => window.answer), confirm);
    assert.ok(await trigger.evaluate(el => document.activeElement === el));
  }
});

test('scheduled poll keeps nested evidence, scroll offsets and the focused task', async t => {
  const { page, responses, refresh } = await overview(t, { clock: true });
  await page.setViewportSize({ width: 390, height: 844 });
  const task = responses['task-summary'];
  task.dates = Array.from({ length: 14 }, (_, i) => `2026-12-${i + 10}`);
  task.matrix = Array.from({ length: 9 }, (_, i) => ({
    taskId: `job-${i}`, taskName: `合成任务 ${i}`,
    days: task.dates.map(date => ({ date, status: 'success', backupSetCount: 1 }))
  }));
  await refresh();
  const group = page.locator('[data-panel="matrix"]');
  await group.locator('summary').first().click({ timeout: 2000 });
  const pageSpill = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.equal(await pageSpill(), 0, 'the expanded matrix must scroll inside its panel');
  await group.locator('.matrix-a11y summary').click();
  const link = group.locator('.matrix-a11y a[href="#/tasks/job-5"]');
  await link.focus();
  const offsets = () => page.evaluate(() => [document.querySelector('#view').scrollTop,
    ...[...document.querySelectorAll('.matrix-scroll')].map(el => el.scrollLeft)]);
  await page.evaluate(() => document.querySelectorAll('.matrix-scroll').forEach(el => { el.scrollLeft = 140; }));
  const before = await offsets();
  assert.ok(before.every(n => n > 0));
  task.matrix[1].days[2].status = 'failed';
  await page.clock.fastForward(21000);
  await group.getByText(/1 个任务出现失败/).waitFor({ timeout: 3500 });
  assert.equal(await group.locator('details[open]').count(), 2);
  assert.ok(await link.evaluate(el => el === document.activeElement));
  assert.deepEqual(await offsets(), before);
  assert.equal(await page.locator('#view').evaluate(el => el.scrollWidth - el.clientWidth), 0);
  assert.equal(await pageSpill(), 0, 'the refreshed matrix must keep its text inside the scroll region');
});

test('source loss clears live panels and actions, restores with data, and does not apply to other pages', async t => {
  const { page, responses, faults, refresh } = await overview(t);
  responses['todo-summary'].readyRestores = { count: 1, items: [{ id: 'secret', backupSetCode: '就绪样本' }] };
  responses['backup-summary'].dailyUploads = [{ date: '2026-12-18', count: 2 }, { date: '2026-12-20', count: 1 }];
  responses.active = [{ id: 'live', taskName: '传输样本', status: 'uploading', percent: 40 }];
  await refresh();
  assert.equal(await page.locator('a[href="#/restores/secret"]').count(), 0);
  assert.equal(await page.locator('[data-panel="queue"] .overview-action').getAttribute('href'), '#/todo');
  assert.equal(await page.locator('[data-panel="trend"] .overview-bar').count(), 2);
  for (const key of ['task-summary', 'active', 'backup-summary', 'todo-summary']) faults[key] = { status: 403 };
  await refresh();
  assert.equal(await page.locator('.overview-primary .card, .overview-evidence .card').count(), 0);
  assert.doesNotMatch(await page.locator('#view').textContent(), /就绪样本|传输样本|✓|一切正常/);
  for (const key of Object.keys(faults)) delete faults[key];
  await refresh();
  assert.equal(await page.locator('.overview-primary .card').count(), 3);
  await page.locator('a.active[href="#/overview"]').focus();
  await page.locator('.sidebar a[href="#/todo"]').click();
  await page.locator('nav a.active[href="#/todo"]').waitFor();
  assert.equal(await page.locator('.overview-layout').count(), 0);
});

test('a fresh HTTP response cannot promote an expired measurement or hide active alerts', async t => {
  const { page, responses, refresh } = await overview(t);
  const measured = new Date(Date.now() - 120000).toISOString();
  responses['task-summary'].capacity.measuredAt = measured;
  responses['resource-overview'] = [{ id: 'client', hostname: '测试客户端', activeAlertCount: 1, cpuPercent: 15 }];
  await refresh();
  assert.equal(await page.locator('.capacity-card').count(), 0);
  const summary = await page.locator('.dashboard-statusbar').innerText();
  assert.match(summary, /磁盘容量数据过期/);
  assert.match(summary, /1 台客户端有活动告警/);
  assert.equal(await page.locator('.source-history time').getAttribute('datetime'), measured);
});
