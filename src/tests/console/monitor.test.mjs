import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const origin = 'http://monitor.invalid';
const www = new URL('../../src/BackupMonitor.Api/wwwroot/', import.meta.url);
const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const at = minute => new Date(Date.UTC(2026, 11, 20, 11, minute)).toISOString();
const client = (n, status = 'online') => ({
  id: id(n), hostname: 'office-' + n, displayName: '测试分机 ' + n, status, runtimeState: 'idle',
  agentVersion: '1.0', activeAlertCount: 0, taskCount: 1, lastHeartbeatAt: at(15), lastSeenAt: at(20),
  lastMetrics: { cpuPercent: 18, receivedAt: at(10) }, disks: [], userSessions: [], monitoredServices: []
});
const session = (n, status = 'uploading') => ({
  sessionId: id(n), clientId: id(1), clientDisplayName: '测试分机 1', hostname: 'office-1',
  taskId: id(100), taskName: '传输任务 ' + n, businessUnitName: '账套 ' + n, status,
  totalBytes: 1000, uploadedBytes: 500, totalFiles: 1, percent: 50, startedAt: at(5), idleSeconds: 30,
  lastActivityAt: at(15), stalled: false, recentRates: [], bytesPerSecond: null, etaSeconds: null
});
const row = (page, n) => page.locator('tr[data-row-key="' + id(n) + '"]');
const link = (page, n) => page.locator('#view a[href="#/clients/' + id(n) + '"]');
const action = (root, name) => root.locator('[data-action="' + name + '"]');
const focused = el => el.evaluate(node => document.activeElement === node);
const unavailable = /未核实|无法|失败|不可用|未更新|未获取|未知/;

// Actual console modules, simulated HTTP and deterministic local time.
async function monitor(t, routeName, { clients = [client(1)], sessions = [session(1)], finished = [],
  points = [], faults = {}, permissions = [], clock = false } = {}) {
  const browser = await chromium.launch();
  const page = await browser.newPage({ timezoneId: 'UTC', viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(4500);
  const errors = [], writes = [], queries = [];
  page.on('pageerror', error => errors.push(error.message));
  t.after(async () => {
    await browser.close();
    assert.deepEqual(errors, []);
  });
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith('/api/')) {
      const file = new URL(url.pathname.slice(1) || 'index.html', www);
      return file.href.startsWith(www.href) ? route.fulfill({ path: fileURLToPath(file) }) : route.abort();
    }
    const path = url.pathname.split('/').slice(4).join('/');
    const q = Object.fromEntries(url.searchParams);
    const send = data => route.fulfill({ json: { success: true, data } });
    const fail = status => route.fulfill({ status, json: { success: false, error: { message: 'mock-error' } } });
    const paged = list => {
      const size = +q.pageSize, start = (+q.page - 1) * size;
      return send({ items: list.slice(start, start + size), totalCount: list.length, page: +q.page, pageSize: size });
    };
    if (path === 'me') return req.headers().authorization
      ? send({ id: id(999), displayName: '值班员', permissions: ['clients.read', ...permissions] }) : fail(401);
    if (path === 'refresh') return send({ accessToken: 'fixture' });
    if (path === 'server-identity') return send({ version: '1.0' });
    if (faults[path]) return fail(faults[path]);
    if (path === 'reports/client-summary') return send({ totalClients: clients.length,
      byStatus: [...new Set(clients.map(c => c.status))].map(value => ({
        value, count: clients.filter(c => c.status === value).length
      })) });
    if (path === 'clients/agent-version-status') return send({ bundledVersion: '1.0', outdatedClients: [] });
    if (path === 'deployment-status') return fail(403);
    if (path === 'clients') {
      queries.push(q);
      return paged(clients.filter(c => (q.status ? c.status === q.status : q.includeRevoked === 'true' || c.status !== 'revoked')
        && (!q.keyword || c.hostname.includes(q.keyword))));
    }
    if (path === 'upload-sessions/active') return send(sessions);
    if (path === 'upload-sessions/queue-status') return send({
      activeUploads: sessions.length, globalLimit: 8, queuedItems: 0, waitingForUploadSlot: 0, waitingInRun: 0
    });
    if (path === 'upload-sessions/finished') return paged(finished);
    const [resource, key, operation] = path.split('/');
    if (req.method() === 'POST') {
      writes.push({ path, body: req.postData() ? req.postDataJSON() : null });
      const item = sessions.find(s => s.sessionId === key);
      if (item && operation === 'pause') item.status = 'paused';
      if (item && operation === 'resume') item.status = 'uploading';
      if (item && operation === 'cancel') sessions.splice(sessions.indexOf(item), 1);
      return send(null);
    }
    if (resource === 'clients' && operation === 'metrics') return send({ clientId: key, points, from: at(-1440), to: at(21) });
    const item = clients.find(c => c.id === key);
    return item ? send(item) : fail(404);
  });
  if (clock) await page.clock.install({ time: new Date(at(21)) });
  await page.goto(origin + '/#/' + routeName);
  await page.locator('#view').waitFor();
  return { page, writes, queries };
}

test('client query, pagination, polling and detail return preserve the chosen object', async t => {
  const clients = Array.from({ length: 22 }, (_, i) => client(i + 1));
  const { page, queries } = await monitor(t, 'clients', { clients });
  await page.fill('#f_kw', ' office- ');
  const filtered = page.waitForRequest(r => new URL(r.url()).searchParams.get('keyword') === 'office-');
  await page.getByRole('button', { name: '查询', exact: true }).click();
  await filtered;
  await page.locator('[data-page-delta="1"]').click();
  const target = link(page, 21);
  await target.focus();
  assert.equal(queries.at(-1).page, '2');
  clients[20].displayName = '轮询更新后的分机';
  await page.evaluate(() => window.LOADERS.clients());
  assert.match(await target.innerText(), /更新后的分机/);
  assert.ok(await focused(target));
  await target.press('Enter');
  await page.locator('.runtime-shell a[href="#/clients"]').click();
  await target.waitFor();
  assert.ok(await focused(target));
  assert.equal(await page.inputValue('#f_kw'), 'office-');
  assert.equal(queries.at(-1).page, '2');
});

test('status chips, explicit revoked scope and reset agree with the returned rows', async t => {
  const { page, queries } = await monitor(t, 'clients', { clients: [client(1), client(2, 'offline'), client(3, 'revoked')] });
  await row(page, 1).waitFor();
  assert.equal(await row(page, 3).count(), 0);
  await page.locator('#client-summary-chips [data-filter-value="offline"]').click();
  await row(page, 1).waitFor({ state: 'detached' });
  assert.equal(await page.inputValue('#f_status'), 'offline');
  await page.locator('#client-scope [data-arg="revoked"]').click();
  await row(page, 3).waitFor();
  assert.equal(queries.at(-1).status, 'revoked');
  await page.locator('#client-scope [data-arg="all"]').click();
  await row(page, 1).waitFor();
  assert.equal(queries.at(-1).includeRevoked, 'true');
  assert.equal(await page.locator('#view tbody tr[data-row-key]').count(), 3);
  await page.locator('#client-scope [data-arg="active"]').click();
  await row(page, 3).waitFor({ state: 'detached' });
  assert.equal(await page.inputValue('#f_status'), '');
});

test('read only clients have no administration controls on list or detail', async t => {
  const { page, writes } = await monitor(t, 'clients');
  await link(page, 1).waitFor();
  const controls = page.locator('#view [data-sel], #view [data-action="metrics"], #view [data-action="addService"], #view [data-action="revoke"]');
  assert.equal(await controls.count(), 0);
  await link(page, 1).click();
  await page.locator('.runtime-shell').waitFor();
  assert.equal(await controls.count(), 0);
  assert.deepEqual(writes, []);
});

test('busy clients cannot join a destructive batch and hidden selections do not follow page changes', async t => {
  const clients = Array.from({ length: 21 }, (_, i) => client(i + 1));
  clients[0].runtimeState = 'uploading';
  const { page } = await monitor(t, 'clients', { clients, permissions: ['clients.manage'] });
  await row(page, 1).locator('[data-sel]').check();
  await page.getByRole('button', { name: '注销', exact: true }).first().waitFor();
  assert.ok(await page.getByRole('button', { name: '注销', exact: true }).first().isDisabled());
  await page.locator('[data-page-delta="1"]').click();
  await row(page, 21).waitFor();
  assert.equal(await page.locator('[data-ui-action="batch"]').count(), 0);
});

test('offline detail separates last communication, heartbeat and historical sample time', async t => {
  const { page } = await monitor(t, 'clients/' + id(1), { clients: [client(1, 'offline')], clock: true });
  const shell = page.locator('.runtime-shell');
  const text = await shell.innerText();
  for (const marker of ['最后通信', '最近心跳', '最近采样', '历史', '离线']) assert.ok(text.includes(marker), marker);
  const html = await shell.innerHTML();
  for (const time of ['11:20', '11:15', '11:10']) assert.ok(html.includes(time), time);
});

test('no metrics must not report zero resource usage or draw invented samples', async t => {
  const c = { ...client(1), lastMetrics: null, lastHeartbeatAt: null, lastSeenAt: null };
  const { page } = await monitor(t, 'clients/' + c.id, { clients: [c] });
  const shell = page.locator('.runtime-shell');
  assert.match(await shell.innerText(), /暂无采样/);
  assert.doesNotMatch(await shell.innerText(), /\b0(?:\.0+)?%/);
  assert.equal(await shell.locator('.runtime-chart svg').count(), 0);
});

test('a missing resource measurement breaks the line and other missing series stay empty', async t => {
  const points = [11, 12, null, 14, 15].map((cpuPercent, i) => ({ cpuPercent, memoryPercent: null, receivedAt: at(i) }));
  const { page } = await monitor(t, 'clients/' + id(1), { points, clock: true });
  await page.locator('.runtime-shell').waitFor();
  const lengths = await page.locator('.runtime-chart svg polyline').evaluateAll(lines => lines.map(line => line.points.numberOfItems));
  assert.deepEqual(lengths, [2, 2]);
});

test('failed metrics history is distinct from an empty history and the current client is still visible', async t => {
  const { page } = await monitor(t, 'clients/' + id(1), { faults: { ['clients/' + id(1) + '/metrics']: 503 } });
  const text = await page.locator('.runtime-shell').innerText();
  assert.match(text, /测试分机 1/);
  assert.match(text, unavailable);
  assert.doesNotMatch(text, /0 个心跳点/);
});

test('a late client detail response cannot replace a different client', async t => {
  const { page } = await monitor(t, 'clients', { clients: [client(1), client(2)] });
  let release;
  const wait = new Promise(resolve => { release = resolve; });
  await page.route('**/clients/' + id(1), async route => {
    await wait;
    await route.fulfill({ json: { success: true, data: client(1) } });
  });
  const requested = page.waitForRequest('**/clients/' + id(1));
  await link(page, 1).click();
  await requested;
  await page.evaluate(key => { location.hash = '#/clients/' + key; }, id(2));
  await page.locator('.runtime-shell').getByText('测试分机 2').first().waitFor();
  const finished = page.waitForResponse('**/clients/' + id(1));
  release();
  await finished;
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.match(await page.locator('.runtime-shell').innerText(), /测试分机 2/);
});

test('100% received and verifying transfers have not committed and controls follow session state', async t => {
  const sessions = ['received', 'verifying'].map((s, i) => ({ ...session(i + 1, s), uploadedBytes: 1000, percent: 100 }));
  sessions.push({ ...session(3), totalBytes: 0, uploadedBytes: 0, percent: 0 });
  const { page } = await monitor(t, 'transfers', { sessions, permissions: ['tasks.upload'] });
  for (const [n, label] of [[1, '待校验'], [2, '校验中']]) {
    const text = await row(page, n).innerText();
    assert.ok(text.includes(label), label);
    assert.match(text, /100(?:\.0+)?%/);
    assert.doesNotMatch(text, /已入库/);
    assert.equal(await action(row(page, n), 'pause').count(), 0);
  }
  assert.equal(await action(row(page, 1), 'cancel').count(), 1);
  assert.equal(await action(row(page, 2), 'cancel').count(), 0);
  assert.equal(await row(page, 3).getByRole('progressbar').count(), 0);
  assert.doesNotMatch(await row(page, 3).innerText(), /NaN|Infinity/);
});

test('transfer controls pause, resume and require explicit cancellation', async t => {
  const { page, writes } = await monitor(t, 'transfers', { permissions: ['tasks.upload'] });
  const current = row(page, 1);
  await action(current, 'pause').click();
  await action(current, 'resume').click();
  await action(current, 'cancel').click();
  await page.locator('#overlay [data-close]').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('#overlay').waitFor({ state: 'detached' });
  assert.deepEqual(writes.map(w => w.path.split('/').at(-1)), ['pause', 'resume']);
  await action(current, 'cancel').click();
  await page.locator('#overlay [data-ok]').click();
  await current.waitFor({ state: 'detached' });
  assert.deepEqual(writes.map(w => w.path), ['pause', 'resume', 'cancel'].map(op => 'upload-sessions/' + id(1) + '/' + op));
});

test('read-only transfers keep data on queue failure and distinguish an unavailable active list', async t => {
  const faults = { 'upload-sessions/queue-status': 503 };
  const { page, writes } = await monitor(t, 'transfers', { faults });
  const view = page.locator('#vwrap');
  await row(page, 1).waitFor();
  assert.match(await view.innerText(), unavailable);
  assert.equal(await view.locator('[data-action="pause"], [data-action="cancel"]').count(), 0);
  faults['upload-sessions/active'] = 503;
  delete faults['upload-sessions/queue-status'];
  await page.evaluate(() => window.LOADERS.transfers());
  assert.match(await view.innerText(), unavailable);
  assert.doesNotMatch(await view.innerText(), /当前没有正在传输|暂无传输/);
  delete faults['upload-sessions/active'];
  await page.locator('#view [data-refresh]').click();
  await row(page, 1).waitFor();
  assert.deepEqual(writes, []);
});

test('finished sessions preserve the expanded second page and return focus from client details', async t => {
  const finished = Array.from({ length: 51 }, (_, i) => ({
    ...session(i + 1, 'committed'), uploadedBytes: 1000, completedAt: at(20), backupSetCode: 'ARCHIVE-' + (i + 1)
  }));
  const { page } = await monitor(t, 'transfers', { finished, sessions: [] });
  await page.locator('#vfinished summary').click();
  const body = page.locator('#vfinished-body');
  await body.getByText('ARCHIVE-1', { exact: true }).waitFor();
  assert.match(await body.innerText(), /已入库/);
  await body.locator('[data-page-delta="1"]').click();
  await body.getByText('ARCHIVE-51', { exact: true }).waitFor();
  const target = body.locator('a[href="#/clients/' + id(1) + '"]');
  await target.focus();
  await page.evaluate(() => window.LOADERS.transfers());
  assert.ok(await focused(target));
  await target.click();
  await page.locator('.runtime-shell a[href="#/transfers"]').click();
  await body.getByText('ARCHIVE-51', { exact: true }).waitFor();
  assert.ok(await page.locator('#vfinished').evaluate(el => el.open));
  assert.ok(await focused(target));
});

test('maintenance requires a reason and sends the chosen duration once', async t => {
  const { page, writes } = await monitor(t, 'clients', { permissions: ['clients.manage'] });
  const current = row(page, 1);
  await current.locator('details.act-menu summary').click();
  await action(current, 'maintenance').click();
  const dialog = page.locator('#overlay');
  await dialog.locator('[name="hours"]').selectOption('2');
  await dialog.locator('[data-ok]').click();
  assert.ok(await dialog.isVisible());
  assert.deepEqual(writes, []);
  await dialog.locator('[name="reason"]').fill('  例行维护演练  ');
  await dialog.locator('[data-ok]').click();
  await dialog.waitFor({ state: 'detached' });
  assert.deepEqual(writes, [{
    path: 'clients/' + id(1) + '/maintenance', body: { hours: 2, reason: '例行维护演练' }
  }]);
});

test('scheduled transfer polling keeps focus on the same session after rows reorder', async t => {
  const sessions = [session(1), session(2)];
  const { page } = await monitor(t, 'transfers', { sessions, clock: true });
  // Multiple tasks can share a client link, so focus needs the session ID.
  const target = row(page, 1).locator('a[href="#/clients/' + id(1) + '"]');
  await target.focus();
  sessions[0].uploadedBytes = 750;
  sessions[0].percent = 75;
  sessions.reverse();
  await page.clock.fastForward(6000);
  await row(page, 1).getByText(/75(?:\.0+)?%/).first().waitFor();
  assert.equal(await page.locator('#vwrap tr[data-row-key]').first().getAttribute('data-row-key'), id(2));
  assert.ok(await focused(target));
});

test('client scope preserves compatible filters and selection always matches the visible batch', async t => {
  const clients = [client(1, 'offline'), client(2, 'offline'), client(3), client(4, 'revoked')];
  const { page, queries, writes } = await monitor(t, 'clients', { clients, permissions: ['clients.manage'] });
  await row(page, 3).waitFor();
  await page.fill('#f_kw', 'office-');
  await page.selectOption('#f_status', 'offline');
  await row(page, 3).waitFor({ state: 'detached' });
  const all = page.locator('[data-selall]');
  await row(page, 1).locator('[data-sel]').check();
  assert.ok(await all.evaluate(el => el.indeterminate));
  await all.check();
  assert.equal(await page.locator('[data-sel]:checked').count(), 2);
  assert.match(await page.locator('#bb-clients').innerText(), /已选 2 项/);
  const change = page.waitForResponse(r => new URL(r.url()).searchParams.get('includeRevoked') === 'true');
  await page.locator('#client-scope [data-arg="all"]').click();
  await change;
  assert.equal(queries.at(-1).keyword, 'office-');
  assert.equal(queries.at(-1).status, 'offline');
  assert.equal(await page.locator('#bb-clients button').count(), 0);
  assert.deepEqual(writes, []);
});

test('failed group lookup allows a rename without sending a group change', async t => {
  const c = { ...client(1), clientGroupId: id(501) };
  const { page } = await monitor(t, 'clients', { clients: [c], faults: { 'clients/groups': 503 }, permissions: ['clients.manage'] });
  let body;
  await page.route('**/clients/' + c.id, async route => {
    if (route.request().method() !== 'PATCH') return route.fallback();
    body = route.request().postDataJSON();
    await route.fulfill({ json: { success: true, data: c } });
  });
  await row(page, 1).locator('.act-menu summary').click();
  await action(row(page, 1), 'edit').click();
  await page.locator('#overlay [name="displayName"]').fill('新名称');
  assert.match(await page.locator('#overlay').innerText(), /保留原分组/);
  await page.locator('#overlay [data-ok]').click();
  await page.locator('#overlay').waitFor({ state: 'detached' });
  assert.deepEqual(body, { displayName: '新名称' });
});

test('a real zero sample and a missing disk value remain distinct', async t => {
  const c = { ...client(1), lastMetrics: { cpuPercent: 0, agentUptimeSeconds: 0, receivedAt: at(12) },
    disks: [{ driveName: 'D:', freeBytes: null, totalBytes: 8192 }, { driveName: 'E:', freeBytes: 0, totalBytes: 8192 }] };
  const { page } = await monitor(t, 'clients/' + c.id, { clients: [c] });
  await page.locator('.runtime-kpi').first().waitFor();
  assert.match(await page.locator('.runtime-kpis').innerText(), /0\.0%/);
  assert.match(await page.locator('.runtime-kpis').innerText(), /0 秒/);
  assert.doesNotMatch(await page.locator('tr').filter({ hasText: 'D:' }).innerText(), /0\.0%|0 B/);
  assert.match(await page.locator('tr').filter({ hasText: 'E:' }).innerText(), /0\.0%/);
});

test('rounded percentages cannot claim all bytes and failed verification stays separate from committed', async t => {
  const nearly = { ...session(1), totalBytes: 100000, uploadedBytes: 99999, percent: 100 };
  const rejected = { ...session(2, 'failed'), uploadedBytes: 1000, errorCode: 'FILE_HASH_MISMATCH' };
  const { page } = await monitor(t, 'transfers', { sessions: [nearly], finished: [rejected] });
  assert.doesNotMatch(await row(page, 1).innerText(), /100%/);
  await page.locator('#vfinished summary').click();
  assert.match(await row(page, 2).innerText(), /校验失败/);
  assert.doesNotMatch(await row(page, 2).innerText(), /已入库/);
});
