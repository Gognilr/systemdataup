/* js/views/plans.js —— 备份计划（多任务编组，按顺序执行）

   计划解决的是客户端调度做不到的那件事：跨机器的顺序执行。
   Agent 只知道自己那台机器的 cron，A 机器无从知道 B 机器传完没有，
   所以「先备财务库、再备 ERP」必须由服务端排队。 */
import { api } from '../api.js';
import { App, ACTIONS, LOADERS } from '../state.js';
import {
  esc, fmtDT, actBtn, tableHtml, emptyState, toast, errToast,
  confirmModal, formModal, openModal
} from '../ui.js';
import { loading, syncInFlightButtons } from '../app.js';
// 执行详情与运行记录页共用同一份实现：同一次执行在两个页面上长得不一样，
// 人没有办法判断哪一边是真的。
import { openRunModal, RUN_STATUS, statusPill } from './run-detail.js';

import { can, mountDuty, repaint, pollDuty, failure } from '../duty.js';
import { opening, readTask, mapLimited, confirmScope } from './schedule-scope.js';

const WEEK = ['一', '二', '三', '四', '五', '六', '日'];

function scheduleText(p) {
  const days = (p.daysOfWeek || []).map(d => WEEK[d - 1]).join('、');
  const when = p.scheduleKind === 'weekly' ? '每周' + days : p.scheduleKind === 'daily' ? '每天' : '';
  if (!when || !p.runAt || (p.scheduleKind === 'weekly' && !days)) return '未配置';
  return when + ' ' + p.runAt;
}

function localTime(value, timeZone) {
  if (!value || !timeZone) return '未知';
  try {
    return new Intl.DateTimeFormat('sv-SE', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(value));
  } catch { return '未知'; }
}

function scope(p) {
  if (!p.items?.length) return '未配置任务';
  const rows = p.items.map((i, n) => `<span class="sub">${n+1}. ${esc(i.clientName)} · ${esc(i.taskName)}${i.taskEnabled ? '' : '（停用）'}</span>`);
  const count = new Set(p.items.map(i => i.clientId)).size;
  return `<b>${count} 台客户端 · ${rows.length} 个任务</b>${rows[0]}`
    + (rows.length > 1 ? `<details data-scope="${esc(p.id)}"><summary data-focus="scope-${esc(p.id)}">其余 ${rows.length-1} 项</summary>${rows.slice(1).join('')}</details>` : '');
}

function planActions(p) {
  const btn = (action, label, cls, allowed = true) => actBtn({ view: 'plans', id: p.id, action, label, cls, allowed,
    why: p.activeRun ? '上次执行尚未结束' : '未配置任务' });
  return `<div class="duty-actions">
    ${can('tasks.upload') ? btn('trigger', '立即执行', 'primary', !p.activeRun && !!p.items?.length) : ''}
    ${btn('history', '历史')}
    ${can('tasks.manage') ? btn('edit', '编辑') + btn('del', '删除', 'danger') : ''}
    </div>`;
}

function runCell(r, p) {
  return `${statusPill(RUN_STATUS, r.status)} ${actBtn({view:'plans', action:'run', id:r.id, label:'查看'})}
    <span class="sub">${esc(localTime(r.startedAt || r.createdAt, p.timezone))} · 成功 ${esc(r.succeededItems ?? '未知')} / 失败 ${esc(r.failedItems ?? '未知')} / 共 ${esc(r.totalItems ?? '未知')}</span>`;
}

export async function vPlans() {
  const view = mountDuty('plans', '备份计划', `
    <section class="duty-head" data-preserve-action-focus>
      <div class="duty-title"><h1>备份计划</h1><a href="#/tasks">备份任务 →</a></div>
      <div class="duty-tools">
        <button data-refresh>刷新</button>
        ${can('tasks.manage') ? '<button class="primary" data-ui-action="act" data-view="plans" data-action="create">＋ 新建计划</button>' : ''}
      </div>
    </section>
    <div id="vwrap" data-preserve-action-focus>${loading()}</div>`, App.state.plans ??= {});
  if (!view) return;
  LOADERS.plans = () => view.refresh();
  await pollDuty(view, 60000, current => loadPlans(view, current));
}

async function loadPlans(view, current) {
  const wrap = view.querySelector('#vwrap');
  try {
    const list = await api('/api/v1/admin/backup-plans');
    if (!current()) return;
    App.state.planItems = list;
    const html = tableHtml([
      { l: '计划 / 状态', render: p => `<b>${esc(p.name)}</b><span class="sub">${p.enabled ? '启用' : '已停用'} · ${p.maxConcurrent === 1 ? '顺序执行' : esc(p.maxConcurrent) + ' 并行'}</span>` },
      { l: '作用范围 / 顺序', render: scope },
      { l: '执行时间 / 时区', render: p => `${esc(scheduleText(p))}<span class="sub mono">${esc(p.timezone || '未知')}</span>` },
      { l: '下次执行', render: p => !p.enabled ? '已停用' : !p.items?.length || scheduleText(p) === '未配置' ? '未配置' : esc(localTime(p.nextRunAt, p.timezone)) },
      { l: '最近执行', render: p => p.activeRun ? runCell(p.activeRun, p) : `<div data-last="${esc(p.id)}">正在读取…</div>` },
      { l: '操作', render: planActions }
    ], list, { rowKey: p => p.id, empty: emptyState('first', { glyph: '≣', title: '还没有备份计划', sub: '将多个客户端的任务按顺序或并发编组' }) });
    repaint(view, () => {
      const expanded = new Set([...wrap.querySelectorAll('[data-scope][open]')].map(el => el.dataset.scope));
      wrap.innerHTML = `<div class="duty-results" data-results tabindex="-1">共 ${list.length} 个计划 · 本表按各计划时区显示。手动执行不改变定时安排。</div>
        <div class="schedule-table">${html}</div>`;
      syncInFlightButtons(wrap);
      for (const el of wrap.querySelectorAll('[data-scope]')) el.open = expanded.has(el.dataset.scope);
    });
    await mapLimited(list.filter(p => !p.activeRun), async p => {
      if (!current()) return;
      const box = wrap.querySelector(`[data-last="${CSS.escape(p.id)}"]`);
      try {
        const page = await api(`/api/v1/admin/backup-plans/${p.id}/runs?page=1&pageSize=1`, { signal: AbortSignal.timeout(10000) });
        if (current()) box.innerHTML = page.items?.length ? runCell(page.items[0], p) : p.lastRunAt ? '结果未知' : '暂无执行记录';
      } catch (e) { if (current()) box.textContent = '执行记录' + failure(e); }
    });
  } catch (e) { if (current()) wrap.innerHTML = `<div class="duty-empty">计划列表${failure(e)}，请刷新重试</div>`; }
}

/* ── 表单 ── */

// 任务选择器：勾选 + 上下调序。计划的全部意义在于顺序，所以顺序必须能看见、能改。
function taskPickerHtml() {
  return `<div class="planpick">
    <div class="planpick-head"><b>已选任务（按执行顺序）</b></div>
    <ol id="planChosen" class="planpick-chosen"></ol>
    <div class="planpick-head"><b>可选任务</b><span class="hint">已经属于别的计划的任务不能再选</span></div>
    <div id="planPool" class="planpick-pool">${loading()}</div>
  </div>`;
}

function renderChosen(ov, state) {
  const box = ov.querySelector('#planChosen');
  if (!state.chosen.length) {
    box.innerHTML = '<li class="hint">还没有选任务。计划里一个任务都没有的话，到点不会执行任何东西。</li>';
    return;
  }
  box.innerHTML = state.chosen.map((id, i) => {
    const t = state.byId[id];
    return `<li>
      <span class="planpick-name">${i+1}. ${esc(t ? t.name : id)}<small>${esc(t ? t.clientName : '')}</small></span>
      <span class="planpick-ops">
        <button class="small" data-move="${i}" data-dir="-1" ${i === 0 ? 'disabled' : ''}>↑</button>
        <button class="small" data-move="${i}" data-dir="1" ${i === state.chosen.length - 1 ? 'disabled' : ''}>↓</button>
        <button class="small danger" data-drop="${esc(id)}">移除</button>
      </span></li>`;
  }).join('');
}

function renderPool(ov, state) {
  const box = ov.querySelector('#planPool');
  const rows = state.pool.map(t => {
    const taken = t.planId && t.planId !== state.planId;
    const checked = state.chosen.includes(t.id);
    return `<label class="planpick-row${taken ? ' is-disabled' : ''}">
      <input type="checkbox" data-pick="${esc(t.id)}" ${checked ? 'checked' : ''} ${taken ? 'disabled' : ''}>
      <span class="planpick-name">${esc(t.name)}<small>${esc(t.clientName)} · ${esc(t.applicationName)} · ${esc(t.sourcePath)}</small></span>
      ${taken ? `<span class="status status--mut pill">已在「${esc(t.planName)}」里</span>` : ''}
      ${t.enabled ? '' : '<span class="status status--mut pill">任务已停用</span>'}
    </label>`;
  }).join('');
  box.innerHTML = rows || '<div class="hint">没有可选的备份任务。</div>';
}

async function loadPickerData() {
  const plans = await api('/api/v1/admin/backup-plans');
  const owners = new Map();
  for (const p of plans) for (const it of p.items || []) owners.set(it.taskId, p);
  const tasks = [];
  for (let page = 1; ; page++) {
    const data = await api(`/api/v1/admin/backup-tasks?page=${page}&pageSize=200`);
    tasks.push(...data.items);
    if (tasks.length >= data.totalCount) break;
    if (!data.items.length) throw new Error('任务列表不完整，请重新打开');
  }
  return tasks.map(t => ({
    ...t, clientName: t.clientDisplayName || t.clientHostname || '',
    planId: owners.get(t.id)?.id, planName: owners.get(t.id)?.name
  }));
}

function planFields(v) {
  return [
    { name: 'name', label: '计划名称', type: 'text', value: v.name, required: true, placeholder: '如 夜间全量备份' },
    { name: 'scheduleKind', label: '执行频率', type: 'select', value: v.scheduleKind || 'daily',
      options: [{ v: 'daily', t: '每天' }, { v: 'weekly', t: '每周指定几天' }] },
    { name: 'timezone', label: '时区', type: 'text', value: v.timezone || 'Asia/Shanghai' },
    { name: 'enabled', label: '状态', labelText: '启用该计划', type: 'checkbox', value: v.enabled !== false },
    { name: 'runAt', label: '开始时间', type: 'time', value: v.runAt || '02:00', required: true,
      hint: '到点后按下面的顺序依次驱动；这是计划自己的时区里的时刻' },
    { name: 'daysPick', type: 'static', label: '每周哪几天',
      html: `<div class="weekpick">${WEEK.map((w, i) =>
        `<label><input type="checkbox" data-day="${i + 1}" ${(v.daysOfWeek || []).includes(i + 1) ? 'checked' : ''}>周${w}</label>`).join('')}</div>`,
      hint: '只有「每周指定几天」时才生效' },
    { name: 'maxConcurrent', label: '同时执行几个', type: 'number', value: v.maxConcurrent ?? 1,
      hint: '1 = 严格一个接一个（默认）。填 N 表示最多 N 个同时跑，用来在带宽够的时候压缩总时长' },
    { name: 'tasksPick', type: 'static', label: '编组任务', html: taskPickerHtml(),
      hint: '进了计划的任务，它自己的扫描计划就不再下发给客户端了——否则一天会跑两次' },
    { name: 'itemTimeoutMinutes', label: '单项超时（分钟）', type: 'number', value: v.itemTimeoutMinutes ?? 240, advanced: true,
      hint: '一项等这么久还没结果就判它失败、继续下一项。否则一台关机的客户端能让整晚的计划全部不执行' },
    { name: 'notifyOnFinish', label: '完成通知', labelText: '每次跑完发一条汇总回执', type: 'checkbox', value: v.notifyOnFinish === true, advanced: true,
      hint: '一次计划一条，写明共几项、成功几项、失败几项，并列出失败的项。全部成功也会发——'
        + '收到它才知道计划确实跑了。只对到点触发的执行发，手动点「立即执行」不发。'
        + '打开后，这个计划里的任务自己那条「备份成功通知」会被压掉，以计划为准。' }
  ];
}

function openPlanForm(title, initial, okText, submit) {
  const v = initial || {};
  const state = {
    chosen: (v.items || []).map(i => i.taskId),
    byId: {},
    pool: [],
    planId: v.id, ready: false
  };

  const collect = vals => ({
    name: vals.name,
    enabled: vals.enabled,
    notifyOnFinish: vals.notifyOnFinish === true,
    scheduleKind: vals.scheduleKind,
    runAt: vals.runAt,
    daysOfWeek: state.days,
    timezone: vals.timezone,
    maxConcurrent: Number(vals.maxConcurrent) || 1,
    itemTimeoutMinutes: Number(vals.itemTimeoutMinutes) || 240,
    taskIds: state.chosen
  });

  formModal(title, planFields(v), async vals => {
    await submit(collect(vals));
  }, okText, {
    wide: true, persistent: true,
    validate: vals => {
      if (!state.ready) return '请等待任务范围加载完成';
      if (state.chosen.some(id => !state.byId[id] || (state.byId[id].planId && state.byId[id].planId !== v.id)))
        return '所选任务已变更，请移除失效项或重新打开';
      state.days = [...document.querySelectorAll('[data-day]:checked')].map(el => Number(el.dataset.day));
      if (vals.scheduleKind === 'weekly' && state.days.length === 0) return '「每周指定几天」至少要选一天';
      if (!state.chosen.length) return '计划里至少要有一个任务';
      return '';
    },
    onMount: async ov => {
      // 频率不是每周时，把星期选择收起来——留着只会让人以为它生效
      const syncWeek = () => {
        const weekly = ov.querySelector('[name="scheduleKind"]').value === 'weekly';
        ov.querySelector('[data-static="daysPick"]').style.display = weekly ? '' : 'none';
      };
      ov.querySelector('[name="scheduleKind"]').addEventListener('change', syncWeek);
      syncWeek();

      try {
        const items = await loadPickerData();
        if (!ov.isConnected) return;
        state.pool = items;
        state.ready = true;
        for (const t of items) state.byId[t.id] = t;
        renderPool(ov, state);
        renderChosen(ov, state);
      } catch (e) {
        ov.querySelector('#planPool').innerHTML = `<div class="hint">任务列表加载失败：${esc(e.message)}</div>`;
      }

      ov.addEventListener('change', ev => {
        const pick = ev.target.closest('[data-pick]');
        if (!pick) return;
        const id = pick.dataset.pick;
        if (pick.checked) { if (!state.chosen.includes(id)) state.chosen.push(id); }
        else state.chosen = state.chosen.filter(x => x !== id);
        renderChosen(ov, state);
      });

      ov.addEventListener('click', ev => {
        const move = ev.target.closest('[data-move]');
        if (move) {
          const i = Number(move.dataset.move), d = Number(move.dataset.dir);
          const j = i + d;
          if (j < 0 || j >= state.chosen.length) return;
          [state.chosen[i], state.chosen[j]] = [state.chosen[j], state.chosen[i]];
          renderChosen(ov, state);
          ov.querySelector(`[data-move="${j}"]:enabled`)?.focus();
          return;
        }
        const drop = ev.target.closest('[data-drop]');
        if (drop) {
          state.chosen = state.chosen.filter(x => x !== drop.dataset.drop);
          const box = ov.querySelector(`[data-pick="${drop.dataset.drop}"]`);
          if (box) box.checked = false;
          renderChosen(ov, state);
          box?.focus();
        }
      });
    }
  });
}

ACTIONS['plans:create'] = async () => {
  openPlanForm('新建备份计划', null, '创建', async body => {
    await api('/api/v1/admin/backup-plans', { method: 'POST', body });
    toast('计划已创建', 'ok'); LOADERS.plans();
  });
};

ACTIONS['plans:edit'] = async id => {
  const current = opening();
  const plan = await api(`/api/v1/admin/backup-plans/${id}`);
  if (!current()) return;
  openPlanForm(`编辑计划：${plan.name}`, plan, '保存', async body => {
    await api(`/api/v1/admin/backup-plans/${id}`, { method: 'PUT', body });
    toast('计划已保存', 'ok'); LOADERS.plans();
  });
};

ACTIONS['plans:del'] = async id => {
  const name = App.state.planItems?.find(p => p.id === id)?.name;
  if (!await confirmModal(`删除计划「${name || id}」？其中的任务将恢复各自的扫描计划。`)) return;
  try {
    await api(`/api/v1/admin/backup-plans/${id}`, { method: 'DELETE' });
    toast('计划已删除', 'ok'); LOADERS.plans();
  } catch (e) { errToast(e); }
};

ACTIONS['plans:trigger'] = async id => {
  const current = opening();
  const plan = await api(`/api/v1/admin/backup-plans/${id}`);
  if (!current()) return;
  if (plan.activeRun) { toast('该计划已有执行，请查看进度', 'err'); return; }
  const tasks = await mapLimited(plan.items, i => readTask(i.taskId));
  if (!await confirmScope(`立即执行 · ${plan.name}`, tasks, '计划', current,
    `${plan.enabled ? '' : '计划已停用，仅手动执行本次。'}${scheduleText(plan)} · ${plan.timezone}，不改变定时安排。`)) return;
  try {
    const run = await api(`/api/v1/admin/backup-plans/${id}/trigger`, { method: 'POST' });
    toast('已创建执行记录，请核对各项进度', 'ok');
    LOADERS.plans();
    if (current()) await ACTIONS['plans:run'](run.id);
  } catch (e) { errToast(e); }
};

/* 执行详情走共用实现；取消成功后刷新计划列表，让「当前状态」那一列跟上。 */
ACTIONS['plans:run'] = runId => openRunModal(runId, { current: opening(), allowCancel: can('tasks.manage'), onChange: () => LOADERS.plans() });

ACTIONS['plans:history'] = async planId => {
  const current = opening();
  try {
    const page = await api(`/api/v1/admin/backup-plans/${planId}/runs?page=1&pageSize=30`);
    if (!current()) return;
    openModal('历次执行 · 浏览器时区', tableHtml([
      { l: '开始时间', render: r => fmtDT(r.startedAt || r.createdAt) },
      { l: '触发', render: r => r.triggerSource === 'manual' ? '人工' : '到点' },
      { l: '状态', render: r => statusPill(RUN_STATUS, r.status) },
      { l: '成功 / 失败 / 共', render: r => `${esc(r.succeededItems)} / ${esc(r.failedItems)} / ${esc(r.totalItems)}` },
      { l: '', render: r => `<button class="small" data-ui-action="act" data-view="plans" data-action="run" data-id="${esc(r.id)}">详情</button>` }
    ], page.items || [], { empty: emptyState('first', { glyph: '◷', title: '还没有执行过' }) }), { wide: true });
  } catch (e) { errToast(e); }
};
