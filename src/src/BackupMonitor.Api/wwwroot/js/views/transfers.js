/* 上传进度、校验阶段和最终入库结果分别取证。 */
import { api } from '../api.js';
import { App, ACTIONS, LOADERS } from '../state.js';
import {
  $, esc, status, fmtBytes, fmtRate, fmtDuration, fmtDT, tableHtml, pagerHtml,
  patchRows, xferBar, sparkline, toast, confirmModal
} from '../ui.js';
import { loading } from '../app.js';
import { can, isCurrent, mountDuty, pollDuty, repaint, failure } from '../duty.js';

const base = '/api/v1/admin/upload-sessions/';
const read = path => api(base + path, { signal: AbortSignal.timeout(15000) });
const valid = n => Number.isFinite(n) && n >= 0;
const stalled = r => r.status === 'uploading' && r.stalled === true;
const reviewing = r => ['received', 'verifying'].includes(r.status);
const terminal = r => ['committed', 'failed', 'expired', 'cancelled'].includes(r.status);
const canPause = s => ['created', 'waiting_permission', 'uploading', 'retry_wait'].includes(s);

function client(r, area) {
  const name = r.clientDisplayName || r.hostname || '未命名客户端';
  return `<a data-focus="${area}-${esc(r.sessionId)}" href="#/clients/${esc(r.clientId)}"><b>${esc(name)}</b></a>`
    + (r.hostname && r.hostname !== name ? `<span class="sub mono">${esc(r.hostname)}</span>` : '');
}

function task(r) {
  const files = valid(r.totalFiles) ? ` · ${r.totalFiles} 个文件` : '';
  return `${esc(r.taskName)}${r.businessUnitName ? ` · <b>${esc(r.businessUnitName)}</b>` : ''}`
    + `<span class="sub">开始 ${r.startedAt ? fmtDT(r.startedAt).slice(5) : '时间未知'}${files}</span>`;
}

function sizes(r) {
  const bytes = n => valid(n) ? fmtBytes(n) : '未知';
  return `${bytes(r.uploadedBytes)} / ${bytes(r.totalBytes)}`;
}

// 服务端 percent 有舍入。只有已收齐全部字节才显示 100%，与校验阶段独立。
function progress(r) {
  if (!valid(r.uploadedBytes) || !valid(r.totalBytes) || !r.totalBytes || r.uploadedBytes > r.totalBytes)
    return `进度未知<span class="sub">${sizes(r)}</span>`;
  const p = r.uploadedBytes === r.totalBytes ? 100 : Math.min(99.9, Math.round(1000 * r.uploadedBytes / r.totalBytes) / 10);
  return `<div class="transfer-bytes"><b>${p}%</b><span>${sizes(r)}</span></div>${xferBar(p, stalled(r))}`;
}

function stage(r) {
  if (r.status === 'received') return '<span class="status status--wait">已接收 · 待校验</span>';
  if (stalled(r)) return '<span class="status status--wait pill">疑似停滞</span><span class="sub">上传中</span>';
  return status('upload_status', r.status);
}

function speed(r) {
  if (r.status !== 'uploading') return '—';
  const rates = Array.isArray(r.recentRates) && r.recentRates.length > 1 && r.recentRates.every(valid)
    ? sparkline(r.recentRates) : '';
  return `${valid(r.bytesPerSecond) ? fmtRate(r.bytesPerSecond) : '未知'}${rates}`
    + `<span class="sub">${valid(r.etaSeconds) ? '预计剩余 ' + fmtDuration(r.etaSeconds) : '剩余时间未知'}</span>`;
}

function controls(r) {
  const paused = r.status === 'paused';
  const pause = canPause(r.status);
  if (!can('tasks.upload')) return '只读';
  if (!pause && !paused && r.status !== 'received') return '—';
  const button = (action, label, cls) => `<button class="small ${cls}" data-ui-action="act" data-view="transfers"
    data-action="${action}" data-focus="${action === 'cancel' ? 'cancel' : 'toggle'}-${esc(r.sessionId)}" data-id="${esc(r.sessionId)}">${label}</button>`;
  return `<div class="duty-actions">${paused ? button('resume', '继续上传', 'primary') : pause ? button('pause', '暂停', '') : ''}
    ${button('cancel', '取消', 'danger')}</div>`;
}

const columns = [
  { l: '客户端', render: r => client(r, 'active') },
  { l: '任务 / 业务单元', render: task },
  { l: '上传进度 · 已传 / 总量', render: progress },
  { l: '会话阶段', render: stage },
  { l: '估算速度', num: true, render: speed },
  { l: '静默时长', num: true, render: r => `<span class="${stalled(r) ? 'cell-warn' : ''}">${valid(r.idleSeconds) ? fmtDuration(r.idleSeconds) : '未知'}</span>` },
  { l: '操作', num: true, render: controls }
];

function summary(rows) {
  const stuck = rows.filter(stalled).length;
  const moving = rows.filter(r => r.status === 'uploading');
  const rates = moving.filter(r => valid(r.bytesPerSecond));
  const volume = rows.filter(r => valid(r.uploadedBytes) && valid(r.totalBytes));
  const sum = (list, key) => list.reduce((n, r) => n + r[key], 0);
  const size = volume.length && volume.length === rows.length
    ? `<span>已传 ${fmtBytes(sum(rows, 'uploadedBytes'))} / ${fmtBytes(sum(rows, 'totalBytes'))}</span>` : '';
  return `<div class="duty-title"><h1>${rows.length} 个活动会话</h1>
      ${stuck ? `<strong class="cell-warn">${stuck} 条疑似停滞</strong>` : ''}
      <span>上传中 <b>${moving.length}</b></span><span>校验与入库阶段 <b>${rows.filter(reviewing).length}</b></span>
      <span>已暂停 <b>${rows.filter(r => r.status === 'paused').length}</b></span></div>
    ${rows.length ? `<div class="monitor-meta"><span>${new Set(rows.map(r => r.clientId)).size} 台客户端</span>${size}
      ${rates.length ? `<span>估算合计 ${fmtRate(sum(rates, 'bytesPerSecond'))}（${rates.length}/${moving.length} 条上传有速度）</span>` : ''}</div>` : ''}`;
}

async function loadQueue(view, current) {
  const area = view.querySelector('#transferQueue');
  try {
    const q = await read('queue-status');
    if (!current()) return;
    if (![q?.activeUploads, q?.globalLimit, q?.queuedItems, q?.waitingForUploadSlot, q?.waitingInRun]
      .every(n => Number.isInteger(n) && n >= 0) || q.globalLimit < 1 ||
      q.queuedItems !== q.waitingInRun + q.waitingForUploadSlot) throw Error();
    area.innerHTML = `<strong class="${q.activeUploads >= q.globalLimit ? 'cell-warn' : ''}">上传名额 ${q.activeUploads} / ${q.globalLimit}${q.activeUploads >= q.globalLimit ? ' · 已满' : ''}</strong>
      <span>等待名额 ${q.waitingForUploadSlot}</span><span>执行内排队 ${q.waitingInRun}</span>`;
    view.queued = q.queuedItems;
  } catch (e) {
    if (!current()) return;
    view.queued = null;
    area.innerHTML = `<span class="cell-warn">排队状态${failure(e)}</span>`;
  }
}

function validRow(r) {
  return r?.sessionId && r.clientId && r.status;
}

async function loadActive(view, current) {
  const wrap = view.querySelector('#transferRows');
  const head = view.querySelector('#transferSummary');
  const time = view.querySelector('#transferTime');
  const returningToHistory = view.returnTo?.key.startsWith('finished-');
  try {
    const rows = await read('active');
    if (!current()) return;
    if (!Array.isArray(rows) || rows.some(r => !validRow(r) ||
        !(canPause(r.status) || r.status === 'paused' || reviewing(r)))) throw Error();
    const previous = view.sessions;
    view.sessions = new Set(rows.map(r => r.sessionId));
    head.innerHTML = summary(rows);
    time.textContent = '活动会话获取于 ' + fmtDT(new Date());
    repaint(view, () => {
      const body = wrap.querySelector('tbody');
      if (body && rows.length) {
        patchRows(body, rows, r => r.sessionId, r => columns.map(c => c.render(r)), columns);
      } else {
        wrap.innerHTML = tableHtml(columns, rows, {
          rowKey: r => r.sessionId,
          empty: `<div class="duty-empty">暂无活动会话。预检阶段尚未上传，可到<a href="#/runs">运行记录</a>查看。</div>`
        });
      }
    }, !returningToHistory);
    // 在途会话消失时更新已展开的历史，不能假定消失就是入库。
    if (previous && [...previous].some(id => !view.sessions.has(id))) loadFinished(view);
  } catch (e) {
    if (!current()) return;
    head.innerHTML = `<h1>活动会话${failure(e)}</h1>`;
    time.textContent = '';
    repaint(view, () => { wrap.innerHTML = '<div class="duty-empty" role="alert">无法读取传输进度，将自动重试</div>'; }, !returningToHistory);
  }
}

function result(r) {
  if (r.status === 'committed') {
    const code = r.backupSetCode ? `<a href="#/backups" data-focus="finished-code-${esc(r.sessionId)}">${esc(r.backupSetCode)}</a>` : '无关联备份集';
    return `${status('upload_status', r.status)}<span class="sub">${code}</span>`;
  }
  const reason = [r.errorCode, r.errorMessage].filter(Boolean).join(' · ');
  const label = r.status === 'failed' && r.errorCode === 'FILE_HASH_MISMATCH'
    ? '<span class="status status--err pill">校验失败</span>' : status('upload_status', r.status);
  return `${label}<span class="sub">${esc(reason || '未入库')}</span>`;
}

const finishedColumns = [
  { l: '客户端', render: r => client(r, 'finished') },
  { l: '任务 / 业务单元', render: task },
  { l: '结果 / 备份集或原因', render: result },
  { l: '已传 / 总量', render: sizes },
  { l: '耗时 / 平均速度', num: true, render: r => `${fmtDuration(r.durationSeconds)}<span class="sub">${fmtRate(r.averageBytesPerSecond)}</span>` },
  { l: '重试', num: true, render: r => valid(r.retryCount) ? String(r.retryCount) : '—' },
  { l: '传输结束', num: true, render: r => fmtDT(r.completedAt) }
];

async function loadFinished(view) {
  const box = view.querySelector('#vfinished');
  if (!isCurrent(view) || !box.open) return;
  const st = App.state.transfers;
  const body = view.querySelector('#vfinished-body');
  const seq = ++view.historySeq;
  const live = () => isCurrent(view) && seq === view.historySeq && box.open;
  const returning = view.returnTo?.key.startsWith('finished-') === true;
  try {
    const data = await read(`finished?page=${st.page}&pageSize=${st.pageSize}`);
    if (!live()) return;
    if (!Number.isInteger(data?.totalCount) || !Array.isArray(data.items) || data.items.some(r => !validRow(r) || !terminal(r))
        || data.items.length > data.totalCount) throw Error();
    const last = Math.max(1, Math.ceil(data.totalCount / st.pageSize));
    if (st.page > last) {
      st.page = last;
      return loadFinished(view);
    }
    if (data.totalCount && !data.items.length) throw Error();
    st.totalCount = data.totalCount;
    repaint(view, () => {
      body.innerHTML = `<div class="duty-results" tabindex="-1" data-results>
        <span>获取于 ${fmtDT(new Date())} · 传输结束时间不含后续校验</span>${pagerHtml('transfers', st)}</div>
        <div class="monitor-table">${tableHtml(finishedColumns, data.items, {
          rowKey: r => r.sessionId, empty: '<div class="duty-empty">暂无已结束的会话</div>'
        })}</div>`;
    }, returning);
  } catch (e) {
    if (!live()) return;
    repaint(view, () => {
      body.innerHTML = `<div class="duty-empty" role="alert">第 ${st.page} 页${failure(e)} <button data-retry>重试</button></div>`;
      body.querySelector('button').onclick = () => loadFinished(view);
    }, returning);
  }
}

export async function vTransfers() {
  const st = App.state.transfers ??= { page: 1, pageSize: 50, expanded: false };
  const view = mountDuty('transfers', '传输中', `
    <section id="vwrap"><div class="duty-head">
      <div id="transferSummary"><h1>读取活动会话…</h1></div>
      <div class="duty-tools"><span id="transferTime"></span><button data-refresh>刷新</button></div>
      <div id="transferQueue" class="monitor-meta">正在读取排队状态…</div>
    </div>
    <div class="duty-results" data-results tabindex="-1"><h2>上传与校验</h2>
      <span>100% 只表示字节已传完。校验通过并入库后，在「最近结束」核对结果。</span></div>
    <div class="monitor-table" id="transferRows">${loading()}</div></section>
    <details class="fold-section" id="vfinished"${st.expanded ? ' open' : ''}>
      <summary>最近结束的传输<span class="sub">入库结果、失败原因、取消与过期记录</span></summary>
      <div id="vfinished-body">${loading()}</div>
    </details>`);
  if (!view) return;
  view.dataset.preserveActionFocus = '';
  view.historySeq = 0;
  const history = view.querySelector('#vfinished');
  history.ontoggle = () => {
    st.expanded = history.open;
    if (history.open) loadFinished(view);
  };
  view.addEventListener('click', e => {
    const link = e.target.closest('a[href^="#/clients/"]');
    if (link && !e.ctrlKey && !e.metaKey && !e.shiftKey) st.destination = link.hash;
  });
  // 自动轮询只查活动会话与排队。手动刷新和翻页时同时核对历史。
  LOADERS.transfers = () => Promise.all([view.refresh(), loadFinished(view)]);
  view.querySelector('[data-refresh]').addEventListener('click', () => loadFinished(view));
  await pollDuty(view, () => view.sessions?.size || view.queued ? 5000 : 15000,
    current => Promise.all([loadActive(view, current), loadQueue(view, current)]));
}

for (const [action, message] of Object.entries({
  pause: '已暂停，可从断点继续', resume: '已通知客户端继续上传', cancel: '本次传输已取消'
})) {
  ACTIONS['transfers:' + action] = async id => {
    const view = $('#view');
    if (action === 'cancel' && !await confirmModal('取消这次传输？已上传的部分会作废，下次要重新传。')) return;
    await api(`${base}${id}/${action}`, { method: 'POST' });
    toast(message, 'ok');
    if (isCurrent(view)) await view.refresh();
  };
}
