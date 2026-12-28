import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const www = new URL('../../src/BackupMonitor.Api/wwwroot/', import.meta.url);
const origin = 'https://archive.invalid';
export const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const at = m => new Date(Date.UTC(2026, 11, 26, 2, m)).toISOString();
const rights = ['backups.read', 'backups.manage', 'backups.download'];
export const backup = (n, status = 'available', group = 0) => ({
  id: id(n), backupSetCode: 'BS-' + (310020 - n), taskId: id(400 + group),
  taskName: ['财务账套夜间备份', '生产工单归档', '合同附件增量', '仓库单据备份'][group],
  clientHostname: ['FIN-DB-02', 'MES-SQL-01', 'DOCS-03', 'WMS-01'][group],
  applicationName: ['U8', 'MES', 'OA', 'WMS'][group],
  businessUnitName: ['华东账套', '装配车间', '采购部', '一号库'][group],
  status, verifyingSince: n === 3 ? at(-4) : null, backupBusinessTime: at(-90 - n * 60),
  uploadedAt: at(-80 - n * 60), totalFiles: 2, totalBytes: (345 + n * 91) * 1048576,
  locked: n === 2, retentionUntil: at(14 * 1440 - n * 60), sizeSuspicious: n === 1,
  sizeSuspicionReason: n === 1 ? '容量低于近 7 份备份中位数的 50%，请核对文件是否齐全。' : null
});
function sample() {
  const backups = [backup(1, 'verification_failed'), backup(2), backup(3), { ...backup(4, 'quarantined'), businessUnitName: '华南账套' },
    backup(5, 'available', 1), backup(6, 'verifying', 1), backup(7, 'available', 2), backup(8, 'available', 3),
    backup(9, 'recycle_bin'), backup(10, 'deleted')];
  const requests = ['failed', 'ready', 'ready', 'verifying', 'downloading', 'completed', 'expired', 'requested'].map((status, i) => {
    const b = backups[[0, 1, 4, 6, 7, 1, 4, 6][i]];
    return { id: id(i + 101), backupSetId: b.id, backupSetCode: b.backupSetCode, clientHostname: b.clientHostname,
      requestedAt: at(-5 - i * 9), requestedByName: ['林晓', '周宁', '陈雨'][i % 3], status,
      purpose: ['月末结账前抽查', '异机演练 · 核对上月账目', '找回误删工单', '季度附件抽查', '复核出库单', '财务演练资料交接', '生产工单比对', '提取合同附件'][i],
      errorMessage: i === 0 ? '完整性校验失败：1 个文件缺失或哈希不一致' : null,
      verifiedAt: [1, 2, 4, 5, 6].includes(i) ? at(-3 - i * 9) : null,
      downloadExpiresAt: [1, 4, 5, 6].includes(i) ? at(55 - i * 10) : null,
      downloadedBytes: i === 4 ? 123456789 : i === 5 ? b.totalBytes : 0, completedAt: i === 5 ? at(-20) : null,
      clientIp: [4, 5].includes(i) ? '192.0.2.15' : null };
  });
  return { backups, requests };
}

function detail(b) {
  return { ...b, sourceRoot: 'D:\\Archive\\' + b.businessUnitName, repositoryPath: 'E:\\Repository\\' + b.backupSetCode,
    verifiedAt: b.id === id(1) ? at(-8) : b.status === 'verifying' ? null : b.uploadedAt,
    manifestSha256: 'abcdef09'.repeat(8), retentionLocks: b.locked
      ? [{ reason: '保留演练样本', lockedByName: '值班员', lockedAt: at(-33), active: true, expiresAt: null }] : [],
    files: ['data/full.bak', 'files/index.dat'].map((relativePath, i) => ({
      relativePath, sha256: (i ? 'ab09' : '8e7f').repeat(16), lastModifiedAt: b.backupBusinessTime,
      sizeBytes: i ? 1048576 : b.totalBytes - 1048576, verificationStatus: !i && b.status === 'verification_failed' ? 'failed' : 'verified'
    })) };
}

// Only static console files and synthetic HTTP responses. No route continues to a network.
export async function archive(t, start, { width = 1440, permissions = rights, clock = false, ...overrides } = {}) {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width, height: width === 1440 ? 900 : 1440 },
    deviceScaleFactor: 1, timezoneId: 'Asia/Shanghai', locale: 'zh-CN', reducedMotion: 'reduce' });
  page.setDefaultTimeout(5000);
  const state = { ...sample(), writes: [], queries: [], faults: {}, ...overrides };
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  t.after(async () => { await browser.close(); assert.deepEqual(errors, []); });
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
    const fail = status => route.fulfill({ status, json: { success: false, error: { message: '模拟请求失败' } } });
    const paged = list => send({ items: list.slice((+q.page - 1) * q.pageSize, q.page * q.pageSize), totalCount: list.length });
    if (path === 'me') return req.headers().authorization ? send({ displayName: '演示值班员', permissions }) : fail(401);
    if (path === 'refresh') return send({ accessToken: 'fixture' });
    if (path === 'server-identity') return send({ version: '1.0' });
    const { backups, requests, faults } = state;
    const [resource, key, operation] = path.split('/');
    const b = backups.find(x => x.id === key), r = requests.find(x => x.id === key);
    if (req.method() === 'POST') {
      state.writes.push({ path, body: req.postData() ? req.postDataJSON() : null, key: req.headers()['idempotency-key'] });
      if (faults[path]) return fail(faults[path]);
      if (path === 'restore-requests') {
        const body = req.postDataJSON(), target = backups.find(x => x.id === body.backupSetId);
        requests.unshift({ id: id(150), backupSetId: target.id, backupSetCode: target.backupSetCode,
          status: 'verifying', purpose: body.purpose, requestedAt: at(0), downloadedBytes: 0 });
        return send({ restoreRequestId: id(150), status: 'verifying' });
      }
      if (operation === 'download-token') {
        r.downloadExpiresAt = at(30);
        return send({ restoreRequestId: key, downloadUrl: '/api/v1/downloads/' + id(777), expiresAt: at(30) });
      }
      if (operation === 'verify') { b.verifyingSince = at(0); return send({ operationId: id(999) }); }
      if (operation === 'lock' || operation === 'unlock') b.locked = operation === 'lock';
      if (operation === 'restore-from-recycle-bin') b.status = 'available';
      if (operation === 'recycle') b.status = 'recycle_bin';
      if (key?.endsWith('-batch')) return send({ successCount: req.postDataJSON().backupSetIds.length, failed: [] });
      return send(null);
    }
    state.queries.push({ path, ...q });
    if (state.wait) await state.wait(path, q);
    if (faults[path]) return fail(faults[path]);
    if (path === 'reports/todo-summary') {
      const todo = Object.fromEntries(['criticalAlerts', 'missedBackups', 'problematicTasks', 'pendingApprovalClients',
        'recentAutoEnrollments'].map(k => [k, { count: 0, items: [] }]));
      const items = requests.filter(r => r.status === 'ready');
      return send({ ...todo, readyRestores: { count: items.length, items } });
    }
    if (path === 'reports/backup-summary') return send({ byStatus: [...new Set(backups.map(x => x.status))]
      .map(value => ({ value, count: backups.filter(x => x.status === value).length })) });
    if (path === 'backups' || path === 'backups/groups') {
      const list = backups.filter(x => (!q.taskId || x.taskId === q.taskId) && (!q.keyword || x.backupSetCode.includes(q.keyword))
        && (q.status ? x.status === q.status : !['recycle_bin', 'deleted'].includes(x.status)));
      if (path === 'backups') return paged(list.sort((a, b) =>
        (q.sortDescending === 'false' ? 1 : -1) * (a[q.sortBy] > b[q.sortBy] ? 1 : a[q.sortBy] < b[q.sortBy] ? -1 : 0)));
      return paged([...new Set(list.map(x => x.taskId))].map(taskId => {
        const group = list.filter(x => x.taskId === taskId);
        const { taskName, clientHostname, applicationName, backupBusinessTime, uploadedAt } = group[0];
        const availableCount = group.filter(x => x.status === 'available').length;
        return { taskId, taskName, clientHostname, applicationName, backupSetCount: group.length, availableCount,
          notAvailableCount: group.length - availableCount, latestBusinessTime: backupBusinessTime, latestUploadedAt: uploadedAt,
          totalBytes: group.reduce((n, x) => n + x.totalBytes, 0), businessUnitCount: new Set(group.map(x => x.businessUnitName)).size };
      }));
    }
    if (resource === 'backups' && b) {
      const d = { ...detail(b), ...state.details?.[key] };
      return send(operation === 'files' ? d.files : d);
    }
    if (path === 'restore-requests') return paged(requests.filter(x =>
      (!q.status || x.status === q.status) && (!q.backupSetId || x.backupSetId === q.backupSetId)));
    if (resource === 'restore-requests' && r) return send({ ...r, verificationQueueLength: r.status === 'verifying' ? 0 : null });
    return fail(404);
  });
  if (clock) await page.clock.install({ time: new Date(at(0)) });
  else await page.clock.setFixedTime(new Date(at(0)));
  await page.goto(origin + '/#/' + start);
  await page.locator('#view').waitFor();
  return { page, state };
}
