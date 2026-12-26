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
