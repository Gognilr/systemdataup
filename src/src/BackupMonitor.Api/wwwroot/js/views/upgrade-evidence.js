/* 批次回报是历史记录，当前版本来自客户端详情，两者不能互相替代。 */
import { api } from '../api.js';
import { esc, absTime, laterOf, clientName, tableHtml, L } from '../ui.js';
import { can, failure, repaint } from '../duty.js';
import { mapLimited } from './schedule-scope.js';

const root = '/api/v1/admin/';
const pageSize = 6;
const count = n => Number.isInteger(n) ? n : '未知';
export const batch = n => Number.isInteger(n) ? `第 ${n + 1} 批` : '批次未知';
export const badge = (type, text) => `<span class="status status--${type}">${esc(text)}</span>`;

export function rollout(r) {
  switch (r.status) {
    case 'running': return badge('busy', '推进中');
    case 'pending': return badge('wait', '准备中');
    case 'succeeded': return badge('off', '已结束 · 核对版本');
    case 'failed': return badge('err pill', '失败停批');
    case 'cancelled': return badge('off', '已停止后续批次');
    default: return '状态未知';
  }
}

export function totals(r) {
  return `共 ${count(r.totalCount)} 台 · 服务端成功 ${count(r.succeededCount)}
    <span class="sub"><span class="${r.failedCount ? 'text-error' : ''}">失败 ${count(r.failedCount)}</span>
    · 等待或已发 ${count(r.pendingCount)}</span>`;
}

function core(version) {
  const parts = version?.split('+')[0].trim().split('.') || [];
  if (parts.length < 2 || parts.length > 4 || !parts.every(x => /^\d+$/.test(x) && Number(x) <= 2147483647)) return null;
  return parts.map(Number);
}

function matches(value, target) {
  if (!value || !target) return false;
  if (value.trim().toLowerCase() === target.trim().toLowerCase()) return true;
  const a = core(value), b = core(target);
  return a && b && a.join('.') === b.join('.');
}

function behind(version, target) {
  const a = core(version), b = core(target);
  if (!a || !b) return false;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const delta = (a[i] ?? -1) - (b[i] ?? -1);
    if (delta) return delta < 0;
  }
  return false;
}

export async function clientInfo(clientId) {
  if (!can('clients.read')) return { unavailable: '无权限' };
  try {
    const c = await api(root + 'clients/' + clientId, { signal: AbortSignal.timeout(15000) });
    return c?.id === clientId ? c : { unavailable: '对象未核实' };
  } catch (e) { return { unavailable: e.status === 404 ? '客户端不存在' : failure(e) }; }
}

export function communication(c) {
  return c.unavailable || `${esc(L.client_status[c.status] || '状态未知')}
    <span class="sub">${absTime(laterOf(c.lastSeenAt, c.lastHeartbeatAt))}</span>
    ${!c.lastHeartbeatAt ? '<span class="sub">无心跳时间</span>' : ''}`;
}

export function versions(c, target) {
  if (c.unavailable) return c.unavailable;
  const old = matches(c.agentVersion, target) && behind(c.updaterVersion, target);
  return `<b>${esc(c.agentVersion || '未知')}</b>
    <span class="sub"><span class="${old ? 'cell-warn' : ''}">${old ? '执行器落后' : '执行器'} ${esc(c.updaterVersion || '未回报')}</span></span>`;
}

function evidence(t, c, target) {
  const heartbeat = Date.parse(c.lastHeartbeatAt), dispatched = Date.parse(t.dispatchedAt);
  const fresh = heartbeat > dispatched;
  const mismatch = c.agentVersion && target && !matches(c.agentVersion, target);
  const reported = t.reportedVersion;
  switch (t.status) {
    case 'waiting': return badge('off', '等待本批');
    case 'cancelled': return badge('off', '未下发');
    case 'failed':
      return badge('err pill', '失败') + (t.errorCode === 'rolled_back' ? ' · 已回报回退' : ' · 回退未证实');
    case 'dispatched': {
      let pending = '版本未回报';
      if (['offline', 'suspected_offline'].includes(c.status)) pending = '等待重新上线';
      else if (fresh && mismatch) pending = '心跳版本不符';
      else if (fresh && matches(c.agentVersion, target)) pending = '心跳版本相符，待结果';
      else if (heartbeat <= dispatched) pending = '心跳过旧，待新版本回报';
      return badge('busy', '指令已发') + `<span class="sub">${pending}</span>`;
    }
    case 'succeeded':
      if (!reported) return badge('wait', '版本未回报');
      if (!target) return badge('wait', '目标未知');
      if (!matches(reported, target)) return badge('wait', '回报版本不符');
      return badge('ok', '回报相符') + (mismatch && fresh ? '<span class="sub">当前版本不符</span>' : '');
    default: return '阶段未知';
  }
}

function targetTable(rows, target) {
  return tableHtml([
    { l: '客户端 / 批次', render: ({ t }) => `<b>${esc(clientName(t))}</b><span class="sub">${esc(t.hostname || t.clientId)} · ${batch(t.batchIndex)}</span>` },
    { l: '当前 Agent / 执行器', render: ({ c }) => versions(c, target) },
    { l: '最后通信', render: ({ c }) => communication(c) },
    { l: '下发前 → 版本回报', render: ({ t }) => `${esc(t.versionBefore || '未知')} → ${esc(t.reportedVersion || '—')}
      <span class="sub">${t.dispatchedAt ? '下发 ' + absTime(t.dispatchedAt) : '无下发时间'}</span>` },
    { l: '可验证阶段 / 原因', render: ({ t, c }) => evidence(t, c, target)
      + `<span class="sub">${esc(t.errorCode)} ${esc(t.errorMessage)}</span>` }
  ], rows, { empty: '<div class="empty">暂无目标明细</div>' });
}

// 每次只补读当前六台，沿用有界并发。翻页、换批、关闭和刷新均使旧请求失效。
export function targetPanel(rootEl, id, drawer = false) {
  let page = 1, sequence = 0;
  async function refresh(reset = false) {
    const seq = ++sequence;
    const current = () => rootEl.isConnected && seq === sequence;
    if (reset === true) rootEl.innerHTML = '正在读取目标…';
    try {
      const d = await api(root + 'agent-upgrades/' + id);
      if (!current()) return;
      if (d?.id !== id || !Array.isArray(d.targets)) throw new Error();
      const pages = Math.max(1, Math.ceil(d.targets.length / pageSize));
      page = Math.min(page, pages);
      const list = d.targets.slice((page - 1) * pageSize, page * pageSize);
      const rows = await mapLimited(list, async t => ({ t, c: current() ? await clientInfo(t.clientId) : {} }));
      if (!current()) return;
      const cancelled = d.targets.filter(t => t.status === 'cancelled').length;
      repaint(rootEl, () => {
        rootEl.innerHTML = `<div class="duty-results"><b>目标 ${esc(d.targetVersion || '未知')}</b>
          ${rollout(d)} ${totals(d)} · 取消未发 ${cancelled}
          ${pages > 1 ? `<button class="small" data-focus="prev" ${page === 1 ? 'disabled' : ''}>上一组</button>${page}/${pages}
            <button class="small" data-focus="next" ${page === pages ? 'disabled' : ''}>下一组</button>` : ''}</div>
          ${d.failureReason ? `<div class="notice warning">${esc(d.failureReason)}</div>` : ''}
          ${drawer ? `<div class="notice">${batch(d.currentBatch)} · 计划 ${esc(d.batchPlan)} · ${esc(d.note || '无备注')}
            <br>升级包 ${esc(d.packageUrl)}</div>` : ''}
          ${targetTable(rows, d.targetVersion)}
          <div class="duty-results">下载和安装进度未提供。指令已发后请核对心跳与版本回报，离线期间显示最近记录。</div>`;
      }, false);
    } catch (e) {
      if (current()) rootEl.innerHTML = `<div role="alert" class="duty-empty">目标详情${failure(e)}</div>`;
    }
  }
  rootEl.onclick = e => {
    const dir = e.target.dataset.focus;
    if (dir === 'next' || dir === 'prev') {
      page += dir === 'next' ? 1 : -1;
      rootEl.querySelectorAll('button').forEach(btn => { btn.disabled = true; });
      refresh().then(() => {
        if (rootEl.isConnected && document.activeElement === document.body)
          rootEl.querySelector('button:enabled')?.focus({ preventScroll: true });
      });
    }
  };
  return { refresh, dispose: () => { sequence++; } };
}
