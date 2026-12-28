/* js/views/run-detail.js —— 一次执行的详情弹窗。

   计划页和运行记录页都要打开它，而这两处显示的必须是同一份东西：
   同一次执行在两个页面上长得不一样时，人没有任何办法判断哪一边是真的。 */
import { api } from '../api.js';
import { esc, fmtDT, status, openModal, errToast, closeModal, toast } from '../ui.js';
// C11：业务单元清单与「立即备份」弹窗共用同一份实现。
import { can, failure } from '../duty.js';
import { mapLimited } from './schedule-scope.js';
import { unitQueueHtml, progressOf } from './unit-roster.js';

export const RUN_STATUS = {
  pending: ['排队中', 'wait'], running: ['执行中', 'busy'], completed: ['已完成', 'mut'],
  partial: ['部分失败', 'wait'], failed: ['失败', 'err'], cancelled: ['已取消', 'mut']
};

export const ITEM_STATUS = {
  pending: ['排队中', 'wait'], running: ['执行中', 'busy'], succeeded: ['完成', 'ok'],
  failed: ['失败', 'err'], timeout: ['超时', 'err'], skipped: ['跳过', 'mut'], cancelled: ['已取消', 'mut']
};

/* 一次执行是怎么来的。计划到点、人点了「立即执行」、批量上传、
   预检发现有新备份但名额满了自己排的队——都在同一张表里，
   不写出来的话运行记录里会出现一堆看不出出处的「排队等待上传」。 */
export const RUN_KIND = {
  backup_plan: '备份计划', upload_batch: '批量上传', manual: '手动执行'
};

export const TRIGGER_TEXT = {
  schedule: '到点自动', manual: '人工发起', auto_upload_queued: '预检后自动排队'
};

export function statusPill(map, key) {
  const [text, tone] = map[key] || [key || '—', 'mut'];
  return `<span class="status status--${tone} pill">${esc(text)}</span>`;
}

export function runKindText(run) {
  return RUN_KIND[run.kind] || run.kind || '—';
}

export function runTitle(run) {
  return run.name || run.planName || runKindText(run);
}

const live = run => ['pending', 'running'].includes(run.status);
const read = path => api('/api/v1/admin/' + path, { signal: AbortSignal.timeout(15000) });

export async function openRunModal(runId, { onChange, current = () => true, allowCancel = true, onNavigate } = {}) {
  if (!runId) return;
  let run, html;
  try {
    run = await read('execution-runs/' + runId);
    if (!current() || run.id !== runId) return;
    html = await runBodyHtml(run);
  } catch (e) { if (current()) errToast(e); return; }
  if (!current()) return;
  const ov = openModal(`执行详情：${runTitle(run)}`, html, { wide: true });
  const body = ov.querySelector('.mbody');
  const notice = document.createElement('div');
  notice.className = 'cell-warn';
  notice.setAttribute('role', 'status');
  body.before(notice);
  body.addEventListener('click', e => {
    if (e.target.closest('a[href]') && !e.ctrlKey && !e.metaKey) onNavigate?.();
  });
  if (!live(run)) return;

  const cancel = document.createElement('button');
  if (allowCancel && can('tasks.manage')) {
    cancel.className = 'small danger';
    cancel.dataset.runCancel = '1';
    cancel.textContent = '取消这次执行';
    cancel.addEventListener('click', () => {
      const confirm = openModal('请确认', `<p>取消「${esc(runTitle(run))}」这次执行？等待项将取消，正在运行的指令和上传会中断，本轮扫描结果不会再自动上传。本次共 ${esc(run.totalItems ?? '未知')} 项。</p>`,
        { okText: '确定', persistent: true });
      const ok = confirm.querySelector('[data-ok]');
      ok.addEventListener('click', async () => {
        if (ok.disabled) return;
        ok.disabled = true;
        confirm.querySelector('[data-close]').focus();
        try {
          await api(`/api/v1/admin/execution-runs/${runId}/cancel`, { method: 'POST' });
          closeModal(confirm);
          toast('已取消本次执行', 'ok');
          onChange?.();
        } catch (e) {
          errToast(e);
          ok.disabled = false;
        }
      });
    });
    ov.querySelector('.mfoot').prepend(cancel);
  }

  // 一轮结束后再安排下一轮，慢命令不会被后续轮询永久挤掉。
  let timer;
  async function refresh() {
    if (!ov.isConnected) return;
    try {
      const fresh = await read('execution-runs/' + runId);
      if (!ov.isConnected || fresh.id !== runId) return;
      const html = await runBodyHtml(fresh);
      if (!ov.isConnected) return;
      const top = body.scrollTop;
      const expanded = new Map([...body.querySelectorAll('[data-unit]')].map(el => [el.dataset.unit, el.open]));
      const key = document.activeElement.dataset.focus;
      const restore = body.contains(document.activeElement);
      body.innerHTML = html;
      for (const el of body.querySelectorAll('[data-unit]'))
        if (expanded.has(el.dataset.unit)) el.open = expanded.get(el.dataset.unit);
      if (restore) (body.querySelector(`[data-focus="${CSS.escape(key || '')}"]`) || ov.querySelector('[data-close]')).focus({preventScroll:true});
      body.scrollTop = top;
      notice.textContent = '';
      run = fresh;
      if (!live(run)) {
        if (document.activeElement === cancel) ov.querySelector('[data-close]').focus();
        cancel.remove();
        onChange?.();
        return;
      }
      cancel.disabled = false;
    } catch (e) {
      notice.textContent = `刷新${failure(e)}，以下为上次快照，正在重试。`;
      cancel.disabled = true;
    }
    if (ov.isConnected) timer = setTimeout(refresh, 5000);
  }
  timer = setTimeout(refresh, 5000);
  ov.addEventListener('bm:dismiss', () => clearTimeout(timer), { once: true });
}

const commandNames = { precheck_task: '扫描检查', upload_candidate: '上传候选', upload_latest: '上传最新备份' };
const display = value => esc(value ?? '未知');
const when = value => value ? fmtDT(value) : '未知';

async function commandHtml(item) {
  if (!item.commandId) return '<span class="hint">暂无关联指令</span>';
  let cmd;
  try {
    cmd = await read('backup-tasks/commands/' + item.commandId);
  } catch (e) { return `<span class="cell-warn">指令详情${failure(e)}</span>`; }
  if (cmd.commandId !== item.commandId || (cmd.taskId && cmd.taskId !== item.taskId))
    return '<span class="cell-warn">指令关联不一致，未显示结果</span>';
  const progress = progressOf(cmd);
  const stage = item.status === 'running' && !progress ? ({
    pending: '指令已下发，等待客户端领取',
    claimed: '客户端已领取，等待进度回报',
    running: '客户端执行中，暂无进度回报',
    succeeded: '指令已完成，等待执行项更新'
  })[cmd.status] : '';
  const units = unitQueueHtml(cmd, { live: item.status === 'running' && ['pending','claimed','running'].includes(cmd.status) });
  const result = [cmd.resultCode, cmd.resultMessage].filter(Boolean).join(' · ');
  return `<div>${esc(commandNames[cmd.commandType] || cmd.commandType || '关联指令')} · ${status('command_status', cmd.status)}
    <span class="sub mono">${esc(cmd.commandId)}</span></div>
    ${stage ? `<p>${esc(stage)}</p>` : ''}
    ${progress ? `<p>指令回报 · ${Number.isFinite(progress.percent) ? esc(progress.percent) + '% · ' : ''}${esc(progress.message)}</p>` : ''}
    ${result ? `<p>${esc(result)}</p>` : ''}
    ${units ? `<h4>业务单元 · 预检快照</h4>${units}` : ''}`;
}

function itemHtml(item, command) {
  const key = esc(item.id);
  const failed = ['failed','timeout'].includes(item.status);
  const links = [];
  if (item.taskId && can('tasks.read'))
    links.push(`<a data-focus="task-${key}" href="#/tasks/${encodeURIComponent(item.taskId)}">查看任务</a>`);
  if (item.clientId && can('clients.read'))
    links.push(`<a data-focus="client-${key}" href="#/clients/${encodeURIComponent(item.clientId)}">查看客户端</a>`);
  const end = item.finishedAt ? when(item.finishedAt) : item.status === 'running' ? '执行中' : '未提供';
  const tag = item.commandId ? 'details' : 'section';
  const header = item.commandId ? 'summary' : 'div';
  return `<${tag} data-unit="${key}" class="run-step" data-failed="${failed}">
    <${header} class="run-step-head" data-focus="step-${key}"><span>${Number.isInteger(item.sortOrder) ? item.sortOrder + 1 + '. ' : ''}<b>${esc(item.taskName || '任务名未知')}</b> · ${esc(item.clientName || '客户端未知')}</span>
      ${statusPill(ITEM_STATUS,item.status)}
      ${item.message && item.commandId ? `<span class="run-reason">${esc(item.message)}</span>` : ''}</${header}>
    <div class="run-proof">
      <div class="duty-tools">${links.join(' ')}<span>开始 ${when(item.startedAt)} · 结束 ${end}</span></div>
      ${item.message ? `<p>${esc(item.message)}</p>` : ''}
      ${command}
      ${item.uploadSessionId ? `<p>上传会话 <span class="mono">${esc(item.uploadSessionId)}</span></p>` : ''}
    </div></${tag}>`;
}

export async function runBodyHtml(run) {
  const items = run.items || [];
  const commands = await mapLimited(items, commandHtml);
  const n = state => items.filter(i => i.status === state).length;
  const end = run.finishedAt ? fmtDT(run.finishedAt) : run.status === 'running' ? '进行中'
    : run.status === 'pending' ? '等待执行' : '结束时间未知';
  const complete = items.length === run.totalItems;
  return `<section class="run-report">
    <div class="duty-tools">${statusPill(RUN_STATUS,run.status)}
      <b>本次执行 · 成功 ${display(run.succeededItems)} · 失败 ${display(run.failedItems)} / 共 ${display(run.totalItems)}</b>
      ${complete ? `<span>失败含超时 ${n('timeout')} · 跳过 ${n('skipped')} · 取消 ${n('cancelled')}</span>` : '明细不完整'}</div>
    <div class="kv">
      <div class="row"><div class="k">来源</div><div class="v">${esc(runKindText(run))}${run.planName ? ' · ' + esc(run.planName) : ''} · ${esc(TRIGGER_TEXT[run.triggerSource] || run.triggerSource || '未知')}</div></div>
      <div class="row"><div class="k">并发度</div><div class="v">${run.maxConcurrent === 1 ? '严格顺序（1）' : display(run.maxConcurrent)}</div></div>
      <div class="row"><div class="k">开始 / 结束</div><div class="v">${when(run.startedAt)} → ${end}</div></div>
      <div class="row"><div class="k">单项超时</div><div class="v">${run.itemTimeoutMinutes == null ? '未知' : display(run.itemTimeoutMinutes) + ' 分钟'}</div></div>
    </div>
    <p class="hint">执行 ID　${esc(run.id)} · 创建于 ${when(run.createdAt)}</p>
    <h3>执行项 · ${items.length} 项明细</h3>
    ${items.map((item,i)=>itemHtml(item,commands[i])).join('') || '<p class="hint">未返回执行项</p>'}
    </section>`;
}
