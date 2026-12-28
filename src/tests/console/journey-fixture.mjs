import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const www = new URL('../../src/BackupMonitor.Api/wwwroot/', import.meta.url);
const origin = 'https://journey.invalid';
const at = '2026-12-28T01:56:00Z';
const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');

// One identity and the same objects across overview, duty, transfers and fleet.
export async function journey(t, width = 1440, start = 'overview') {
  const browser = await chromium.launch();
  const errors = [], calls = [];
  t.after(async () => { await browser.close(); assert.deepEqual(errors, []); });
  const page = await browser.newPage({ viewport: { width, height: width === 1440 ? 900 : 1440 },
    timezoneId: 'Asia/Shanghai', locale: 'zh-CN', deviceScaleFactor: 1, reducedMotion: 'reduce' });
  page.setDefaultTimeout(8000);
  page.on('pageerror', e => errors.push(e.message));
  const permissions = ['clients.read', 'tasks.read', 'backups.read', 'alerts.read', 'alerts.handle', 'tasks.upload'];
  const alerts = Array.from({ length: 4 }, (_, i) => ({
    id: id(100+i), title: '归档卷空间不足 · ' + (i+1), message: '剩余空间低于配置阈值，请核对归档卷。',
    status: 'open', category: 'disk_space_low', level: 'critical', clientHostname: 'FIN-DB-0' + (i+1),
    firstOccurredAt: at, lastOccurredAt: at, occurrenceCount: 2, isSilenced: false, recoveredAt: null
  }));
  const clients = Array.from({ length: 12 }, (_, i) => ({
    id: id(i+1), hostname: 'FIN-DB-' + String(i+1).padStart(2,'0'), displayName: '财务分机 ' + (i+1),
    status: 'online', runtimeState: 'idle', agentVersion: '2.4.0', activeAlertCount: i < 4 ? 1 : 0,
    taskCount: 1, lastHeartbeatAt: at, lastSeenAt: at, lastMetrics: { cpuPercent: 18, receivedAt: at },
    disks: [], userSessions: [], monitoredServices: []
  }));
  const sessions = clients.slice(0, 4).map((c, i) => ({
    sessionId: id(200+i), clientId: c.id, clientDisplayName: c.displayName, hostname: c.hostname,
    taskId: id(300+i), taskName: '日结账套 ' + (i+1), businessUnitName: '华东',
    status: ['uploading','verifying','received','paused'][i], totalBytes: 100000000,
    uploadedBytes: i === 1 || i === 2 ? 100000000 : 50000000, totalFiles: 1,
    percent: i === 1 || i === 2 ? 100 : 50, startedAt: at, idleSeconds: 30,
    lastActivityAt: at, stalled: false, recentRates: [], bytesPerSecond: null, etaSeconds: null
  }));
  const groups = ['pendingApprovalClients','recentAutoEnrollments','problematicTasks','missedBackups','readyRestores'];
  const data = {
    refresh: { accessToken: 'fixture' }, me: { displayName: '演示值班员', permissions },
    'server-identity': { version: '2.4.0' },
    'reports/client-summary': { totalClients: clients.length, byStatus: [{ value: 'online', count: clients.length }] },
    'reports/task-summary': { totalTasks: 12, lastSuccessfulUploadAt: at, dates: [], matrix: [],
      capacity: { diskTotalBytes: 1000 * 2**30, diskFreeBytes: 80 * 2**30, repositoryBytes: 650 * 2**30 } },
    'reports/backup-summary': { totalBytes: 650 * 2**30, dailyUploads: [] },
    'reports/alert-summary': { totalActive: 4, byLevel: [{ value: 'critical', count: 4 }], byStatus: [{ value: 'open', count: 4 }] },
    'reports/todo-summary': { ...Object.fromEntries(groups.map(k => [k, { count: 0, items: [] }])),
      criticalAlerts: { count: alerts.length, items: alerts } },
    'clients/resource-overview': clients.map(c => ({ ...c, clientId: c.id, cpuPercent: 18, receivedAt: at })),
    'clients/agent-version-status': { bundledVersion: '2.4.0', outdatedClients: [] },
    'upload-sessions/active': sessions,
    'upload-sessions/queue-status': { activeUploads: 1, globalLimit: 8, queuedItems: 0, waitingForUploadSlot: 0, waitingInRun: 0 },
    'config-backup/status': { latestExportedAt: at, ageDays: 0, overdue: false, overdueDays: 7 },
    'notification-settings/status': { configured: true }
  };
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith('/api/')) {
      const file = new URL(url.pathname.slice(1) || 'index.html', www);
      return file.href.startsWith(www.href) ? route.fulfill({ path: fileURLToPath(file) }) : route.abort();
    }
    const path = url.pathname.split('/').slice(4).join('/');
    calls.push(path);
    const send = data => route.fulfill({ json: { success: true, data } });
    const fail = status => route.fulfill({ status, json: { success: false, error: { message: '演示' } } });
    if (path === 'me' && !req.headers().authorization) return fail(401);
    if (path === 'deployment-status') return fail(403);
    if (Object.hasOwn(data, path)) return send(data[path]);
    const [resource, key, action] = path.split('/');
    const list = { clients, alerts, backups: [], 'backup-tasks': [] }[resource];
    if (!list) return fail(404);
    if (action === 'metrics') return send({ clientId: key, points: [] });
    if (key) return send(list.find(x => x.id === key));
    const q = url.searchParams.get('keyword') || '';
    const items = list.filter(x => (x.hostname || x.title).includes(q));
    return send({ items, totalCount: items.length, page: 1, pageSize: 20 });
  });
  await page.clock.setFixedTime(new Date('2026-12-28T02:00:00Z'));
  await page.goto(origin + '/#/' + start);
  await page.locator('#view').waitFor();
  return { page, data, calls, clients, alerts };
}
