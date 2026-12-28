/* js/views/runs.js —— 运行记录：服务端每一次「执行」，以及此刻的队列。

   这一页原先只查批量上传的批次（operations/upload-batches），
   而计划到点执行、人工立即执行、预检后自动排队的上传走的都是 execution_runs——
   于是最常见的那三类运行在「运行记录」里一条都不出现，页面长期是空的。

   队列名单放在最上面：并发度 1 的计划带着十台服务器时，
   「什么时候轮到我」是这一页要回答的第一个问题，而数字回答不了它。 */
import { api } from '../api.js';
import { App, ACTIONS, LOADERS } from '../state.js';
import {
  $, esc, status, shortId, fmtDT, tableHtml, pagerHtml,
  emptyState, openModal, errToast
} from '../ui.js';
import { loading, syncInFlightButtons } from '../app.js';
import { can, failure, mountDuty, pollDuty, repaint, position } from '../duty.js';
import { opening } from './schedule-scope.js';
import {
  openRunModal, RUN_STATUS, TRIGGER_TEXT, statusPill, runKindText, runTitle
} from './run-detail.js';

/* 有东西在跑或在排队时 5 秒一刷；全静的时候放慢到 30 秒——
   没人守着一个空队列，但新的执行开始时要能自己冒出来。 */
const POLL_BUSY_MS = 5000;
const POLL_IDLE_MS = 30000;

const WAIT_TEXT = {
  running: '执行中',
  waiting_in_run: '等前一项跑完',
  waiting_for_slot: '等上传名额'
};

/* 这一项要客户端做什么。预检只是扫目录算哈希，不占上传名额——
   队列里一排「排队中」而全局上限明明没满时，差别就在这一列。 */
const ITEM_KIND = {
  precheck_task: '扫描检查', upload_candidate: '上传备份', upload_latest: '上传备份'
};

/* 队列里每一项的状态（批量上传批次详情沿用同一套说法） */
const QUEUE_TEXT = {
  pending: '排队中', running: '执行中', succeeded: '完成', failed: '失败',
  timeout: '等超时', skipped: '跳过', cancelled: '已取消'
};

const active = r => ['pending','running'].includes(r.status);
const count = n => esc(n ?? '未知');
const time = value => value ? fmtDT(value) : '未知';
const read = path => api('/api/v1/admin/' + path, { signal: AbortSignal.timeout(15000) });

export async function vRuns() {
  const st = App.state.runs ??= { page: 1, pageSize: 20, totalCount: 0 };
  const view = mountDuty('runs', '运行记录', `
    <section class="duty-head">
      <div class="duty-title"><h1>运行记录</h1><span class="hint">计划、手动执行和批量上传</span></div>
      <div class="duty-tools"><button data-refresh>刷新</button></div>
    </section>
    <div id="queuewrap" class="watch-table" data-preserve-action-focus>${loading()}</div>
    <div id="vwrap" class="watch-table" data-preserve-action-focus>${loading()}</div>`);
  if (!view) return;
  LOADERS.runs = () => view.refresh();
  await pollDuty(view, () => view.busy ? POLL_BUSY_MS : POLL_IDLE_MS, async current => {
    const page = st.page;
    // 分开读取和报错，慢队列不能挡住历史。两区就绪后再恢复跨路由位置。
    async function section(selector, path, label, render) {
      const wrap = view.querySelector(selector);
      try {
        const data = await read(path);
        if (!current()) return;
        repaint(view, () => {
          wrap.innerHTML = render(data);
          syncInFlightButtons(wrap);
        }, false);
        return data;
      } catch (e) {
        if (current()) repaint(view, () => {
          wrap.innerHTML = `<div class="duty-empty" role="alert">${label}${failure(e)}，请刷新重试</div>`;
        }, false);
      }
    }
    const [queue, history] = await Promise.all([
      section('#queuewrap', 'execution-runs/queue', '全局队列', queueHtml),
      section('#vwrap', `execution-runs?page=${page}&pageSize=${st.pageSize}`, '执行历史', data => {
        st.totalCount = data.totalCount;
        const items = data.items;
        return `<div class="duty-results" data-results tabindex="-1"><h2>执行历史</h2>
          <span>本页 ${items.length} 次 · 含失败项 ${items.filter(r => r.failedItems > 0).length} 次</span>
          ${pagerHtml('runs', st)}</div>`
          + tableHtml(RUN_COLUMNS, items, { rowKey: r => r.id, empty: emptyState('first', {
            glyph: '◷', title: data.totalCount ? '当前页暂无执行记录' : '还没有执行记录',
            sub: '计划、手动执行和批量上传将在这里留下记录。'
          }) });
      })
    ]);
    if (!current()) return;
    view.busy = !queue || !history || queue.items.length || history.items.some(active);
    repaint(view, () => {});
  });
}

function detailButton(id, text, focus) {
  if (!id) return esc(text);
  return `<button class="small" data-ui-action="act" data-view="runs" data-action="detail"
    data-focus="${esc(focus)}" data-id="${esc(id)}">${esc(text)}</button>`;
}

function queueHtml(q) {
  const items = q.items;
  const full = q.globalLimit > 0 && q.activeUploads != null && q.activeUploads >= q.globalLimit;
  return `<div class="duty-results"><h2>全局队列</h2>
    <span class="status status--${full ? 'wait' : 'mut'} pill">上传占用 ${count(q.activeUploads)} / ${count(q.globalLimit)}${full ? ' · 已满' : ''}</span>
    <span>共 ${items.length} 项 · 执行中 ${count(q.runningItems)} · 等上传名额 ${count(q.waitingForUploadSlot)} · 等批内放行 ${count(q.waitingInRun)}</span>
    </div>`
    + tableHtml(QUEUE_COLUMNS, items, { rowKey: e => e.itemId, empty: '<div class="hint">当前没有在跑或排队的执行项。</div>' });
}

const QUEUE_COLUMNS = [
  { l: '任务 / 客户端', render: e => `<b>${esc(e.taskName)}</b><span class="sub">${esc(e.clientName)}</span>` },
  { l: '执行步骤', render: e => esc(ITEM_KIND[e.commandType] || e.commandType || '未知') },
  { l: '当前状态', render: e => `<span class="status status--${e.status === 'running' ? 'busy' : 'wait'}">${esc(QUEUE_TEXT[e.status] || e.status || '未知')}</span>
      ${e.wait === 'running' ? '' : `<span class="sub">${esc(WAIT_TEXT[e.wait] || e.wait || '等待原因未知')}</span>`}` },
  { l: '批内序号 / 并发度', render: e => `${Number.isInteger(e.sortOrder) ? e.sortOrder + 1 : '未知'} · ${e.runMaxConcurrent === 1 ? '顺序' : count(e.runMaxConcurrent) + ' 并行'}` },
  { l: '所属执行', render: e => detailButton(e.runId, e.runName || runKindText({kind:e.runKind}), 'queue-' + e.itemId) },
  { l: '开始 / 创建时间', render: e => e.startedAt ? time(e.startedAt) : '创建于 ' + time(e.runCreatedAt) }
];

const RUN_COLUMNS = [
  { l: '执行 / 来源', render: r => `<b>${esc(runTitle(r))}</b>
      <span class="sub">${esc(runKindText(r))}${r.planName && r.planName !== r.name ? ' · ' + esc(r.planName) : ''} · ${esc(TRIGGER_TEXT[r.triggerSource] || r.triggerSource || '未知')}</span>` },
  { l: '整体结果', render: r => statusPill(RUN_STATUS, r.status) },
  { l: '本次执行 / 共计', render: r => `成功 ${count(r.succeededItems)} · <span ${r.failedItems > 0 ? 'class="cell-warn"' : ''}>失败 ${count(r.failedItems)}</span> / 共 ${count(r.totalItems)}
      <span class="sub">${r.maxConcurrent === 1 ? '顺序执行' : count(r.maxConcurrent) + ' 并行'}</span>` },
  { l: '开始 / 结束', render: r => `${r.startedAt ? time(r.startedAt) : '创建于 ' + time(r.createdAt)}
    <span class="sub">${r.finishedAt ? '结束 ' + time(r.finishedAt) : active(r) ? (r.status === 'pending' ? '等待执行' : '尚未结束') : '结束时间未知'}</span>` },
  { l: '操作', render: r => `<div class="duty-actions">${detailButton(r.id, r.failedItems > 0 ? '执行详情' : '详情', 'history-' + r.id)}
    ${r.uploadBatchId && can('operations.batch') ? `<button class="small" data-ui-action="act" data-view="runs" data-action="batch" data-id="${esc(r.uploadBatchId)}">批次详情</button>` : ''}</div>` }
];

ACTIONS['runs:detail'] = runId => {
  const st = App.state.runs, view = $('#view');
  const pos = position(view);
  return openRunModal(runId, { current: opening(), allowCancel: can('tasks.manage'),
    onNavigate: () => { st.returnTo = pos; }, onChange: () => LOADERS.runs() });
};

ACTIONS['runs:batch'] = async id => {
  if (!id || !can('operations.batch')) return;
  const current = opening();
  try {
    const d = await api(`/api/v1/admin/operations/upload-batches/${id}`);
    if (!current() || d.id !== id) return;
    openModal(`批次详情：${d.name || shortId(d.id)}`, `<div class="kv">
      <div class="row"><div class="k">状态</div><div class="v">${status('batch_status', d.status)}</div></div>
      <div class="row"><div class="k">本批次</div><div class="v">${count(d.succeededItems)} 成功 / ${count(d.failedItems)} 失败 / 共 ${count(d.totalItems)}</div></div>
      <div class="row"><div class="k">同时几台</div><div class="v">${esc(d.maxConcurrentClients)} 台</div></div>
    </div><div class="watch-table">${tableHtml([
      { l: '这次备份', render: r => `<span class="mono">${r.candidateBackupSetId ? esc(shortId(r.candidateBackupSetId)) : '未知'}</span>` },
      { l: '识别标识', render: r => `<span class="mono">${esc(r.candidateKey)}</span>` },
      { l: '客户端', k: 'clientHostname' },
      // 排队中的项此前在这张表里根本不存在（没有指令就查不到），并发闸的效果也就无从观察
      { l: '排队', render: r => esc(QUEUE_TEXT[r.queueStatus] || r.queueStatus || '—') },
      { l: '指令状态', render: r => (r.commandStatus ? status('command_status', r.commandStatus) : '—') },
      { l: '上传状态', render: r => (r.uploadSessionStatus ? status('upload_status', r.uploadSessionStatus) : '—') },
      { l: '说明', render: r => esc(r.message || '') }
    ], d.items, { empty: '<div class="empty">批次为空</div>' })}</div>`, { wide: true });
  } catch (e) { errToast(e); }
};
