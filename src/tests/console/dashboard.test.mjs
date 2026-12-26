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
async function overview(t, { data = {}, faults = {}, colorScheme = 'light' } = {}) {
  const browser = await chromium.launch();
  const page = await browser.newPage({ colorScheme, viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  t.after(async () => {
    await browser.close();
    assert.deepEqual(errors, []);
  });
  const responses = {
    'me': { displayName: '测试值班员' }, 'refresh': { accessToken: 'fixture' },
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
  assert.match(await title(), /配置备份从未导出/);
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
    assert.match(await card.innerText(), /磁盘容量未知/);
    assert.doesNotMatch(await card.innerText(), /%|51 GiB|NaN|写满/);
  }
});

test('capacity timestamp belongs to the measurement, including on a failed retry', async t => {
  const { page, responses, faults, refresh } = await overview(t);
  const measured = '2026-12-01T02:00:00.000Z';
  responses['task-summary'].capacity.measuredAt = measured;
  await refresh();
  const card = page.locator('.capacity-card');
  assert.equal(await card.locator('time').count(), 1);
  assert.equal(await card.locator('time').getAttribute('datetime'), measured);
  faults['task-summary'] = { status: 500 };
  await refresh();
  assert.equal(await card.locator('time').getAttribute('datetime'), measured);
  assert.match(await page.locator('#view').innerText(), /历史数据/);
});
