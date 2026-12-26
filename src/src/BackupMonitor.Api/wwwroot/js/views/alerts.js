import { api } from '../api.js';
import { App, ACTIONS, LOADERS } from '../state.js';
import { $, esc, L, status, fmtDT, absTime, prettyJson, pagerHtml, batchBarHtml,
  toast, formModal, confirmModal, openDrawer, closeDrawer } from '../ui.js';
import { loading } from '../app.js';
import { can, isCurrent, mountDuty, pollDuty, position, resume, repaint, failure } from '../duty.js';

const POLL_MS = 15000;
const names = { open: '待接手', acknowledged: '已接手', in_progress: '处理中', recovered: '已恢复', closed: '已关闭', ignored: '已忽略' };
const active = s => ['open', 'acknowledged', 'in_progress'].includes(s);
const mayHandle = () => can('alerts.handle');
const validCount = n => Number.isSafeInteger(n) && n >= 0;
const category = r => r.category === 'endpoint_down' ? '业务探测失败' : L.alert_category[r.category] || r.category || '未分类';
const get = path => api('/api/v1/admin/' + path, { signal: AbortSignal.timeout(15000) });
const action = (r, name, label, cls = '') =>
  `<button class="small ${cls}" data-action="${name}" data-id="${esc(r.id)}">${label}</button>`;

// 列表不提供 recoveredAt。关闭记录可能保留了此前的恢复时间，必须查详情。
function recovery(r, detail = false) {
  const recorded = r.recoveredAt && Number.isFinite(Date.parse(r.recoveredAt));
  if (active(r.status)) return '<span class="status status--wait">仍在告警</span>';
  if (r.status === 'recovered' || recorded) return `<span class="status status--ok">已恢复（系统记录）</span>${detail ? `　${recorded ? fmtDT(r.recoveredAt) : '恢复时间未知'}` : ''}`;
  return detail ? '无恢复记录' : '需查详情';
}

function stage(r) {
  if (r.status === 'recovered') return r.acknowledgedAt ? '已接手' : '无接手记录';
  const tone = { open: 'wait', acknowledged: 'busy', in_progress: 'busy' }[r.status] || 'mut';
  return `<span class="status status--${tone}">${esc(names[r.status] || '状态未知')}</span>`;
}

function alertTable(rows, st) {
  const eligible = rows.filter(r => r.status === 'open').map(r => r.id);
  const all = mayHandle() && eligible.length ? `<input type="checkbox" data-selall="alerts" data-ids="${esc(eligible.join(','))}" aria-label="全选本页待接手告警">` : '';
  const head = `<thead><tr><th>${all} 等级</th><th>告警与对象</th><th>处置 / 负责人</th><th>恢复情况</th>
    <th aria-sort="${st.sortDesc ? 'descending' : 'ascending'}"><button data-focus="sort" data-ui-action="sort" data-sort-key="alerts" data-sort-column="lastOccurredAt">最近发生 ${st.sortDesc ? '↓' : '↑'}</button></th><th>操作</th></tr></thead>`;
  const body = rows.map(r => {
    const id = esc(r.id);
    const ack = mayHandle() && r.status === 'open';
    const select = ack ? `<input type="checkbox" data-sel="${id}" data-selkey="alerts" aria-label="选择 ${esc(r.title)}" ${st.selected.includes(r.id) ? 'checked' : ''}>` : '';
    const object = [r.clientHostname, r.taskName, category(r)].filter(Boolean).map(esc).join(' · ');
    const owner = r.assignedTo ? esc(r.assignedToName || '已指派') : '未指派';
    return `<tr data-row-key="${id}">
      <td><div class="alert-level">${select}${status('alert_level', r.level)}</div></td>
      <td><strong>${esc(r.title)}</strong><span class="sub">${object}</span>${r.message ? `<span class="alert-message">${esc(r.message)}</span>` : ''}</td>
      <td>${stage(r)}<span class="sub">${owner}</span></td>
      <td>${recovery(r)}${r.isSilenced ? '<span class="sub">通知静默中</span>' : ''}</td>
      <td>${absTime(r.lastOccurredAt)}${validCount(r.occurrenceCount) ? `<span class="sub">累计 ${r.occurrenceCount} 次</span>` : ''}</td>
      <td><div class="duty-actions">${action(r, 'detail', '详情')}${ack ? action(r, 'ack', '确认接手', 'primary') : ''}</div></td>
    </tr>`;
  });
  return `<table class="alert-table" aria-label="告警列表">${head}<tbody>${body.join('')}</tbody></table>`;
}

function options(map, selected) {
  return Object.entries(map).map(([key, label]) =>
    `<option value="${key}" ${selected === key ? 'selected' : ''}>${label}</option>`).join('');
}

function syncSelection(wrap) {
  const all = wrap.querySelector('[data-selall]');
  if (!all) return;
  const boxes = wrap.querySelectorAll('[data-sel]');
  const n = wrap.querySelectorAll('[data-sel]:checked').length;
  all.checked = n === boxes.length;
  all.indeterminate = n > 0 && !all.checked;
}

function query(st) {
  const q = new URLSearchParams({ page: st.page, pageSize: st.pageSize, sortBy: st.sortKey, sortDescending: st.sortDesc });
  for (const k of ['level', 'status', 'keyword']) if (st[k]) q.set(k, st[k]);
  if (st.assignedToMe && App.user?.id) q.set('assignedTo', App.user.id);
  return q.toString();
}

async function summary(view, st, current) {
  const root = view.querySelector('#alertSummary');
  try {
    const data = await get('reports/alert-summary');
    if (!current()) return;
    if (!validCount(data?.totalActive) || ![data.byLevel, data.byStatus].every(group =>
      Array.isArray(group) && group.every(item => validCount(item?.count)))) throw Error('invalid summary');
    const chips = (items, field, labels) => items.filter(r => Object.hasOwn(labels, r.value)).map(r =>
      `<button data-focus="${field}-${r.value}" data-filter-field="${field}" data-filter-value="${r.value}"
        aria-pressed="${st[field] === r.value && (field !== 'level' || !st.status)}">${labels[r.value]} <b>${r.count}</b></button>`).join('');
    repaint(view, () => {
      root.innerHTML = `<div class="duty-title"><h1>全局活动告警 ${data.totalActive}</h1>${chips(data.byLevel, 'level', L.alert_level)}</div>
        <div class="alert-counts"><span>全部记录</span>${chips(data.byStatus, 'status', names)}</div>`;
    }, false);
  } catch (e) {
    if (current()) repaint(view, () => { root.innerHTML = `<h1>告警统计${failure(e)}</h1>`; }, false);
  }
}

async function loadRows(view, st, current) {
  const wrap = view.querySelector('#alertRows');
  const params = query(st);
  if (view.lastQuery && view.lastQuery !== params) {
    st.selected = [];
    $('#bb-alerts').replaceChildren();
    if (wrap.contains(document.activeElement)) view.returnTo = { ...position(view), top: 0 };
    wrap.inert = true;
  }
  try {
    const data = await get('alerts?' + params);
    if (!current()) return;
    if (!validCount(data?.totalCount) || !Array.isArray(data.items) || data.items.length > data.totalCount ||
      data.items.some(r => !r?.id || !r.status)) throw Error('invalid page');
    const last = Math.max(1, Math.ceil(data.totalCount / st.pageSize));
    if (st.page > last) {
      st.page = last;
      return loadRows(view, st, current);
    }
    if (data.totalCount && !data.items.length) throw Error('missing page');
    const changed = view.lastQuery && view.lastQuery !== params;
    view.lastQuery = params;
    st.totalCount = data.totalCount;
    st.rows = data.items;
    st.selected = st.selected.filter(id => st.rows.some(r => r.id === id && r.status === 'open'));
    const filtered = st.level || st.status || st.assignedToMe || st.keyword;
    const scope = st.status ? names[st.status] : '活动告警';
    const label = [scope, L.alert_level[st.level], st.assignedToMe && '指派给我', st.keyword && `标题含“${st.keyword}”`].filter(Boolean).join(' · ');
    const empty = filtered ? '没有匹配当前筛选条件的告警' : '暂无活动告警';
    const hasRows = !!st.rows.length;
    const results = `<div class="duty-results" data-results tabindex="-1">
      <strong>${esc(label)}</strong><span>获取于 ${fmtDT(new Date())}</span>${pagerHtml('alerts', st)}</div>`;
    wrap.inert = false;
    if (changed) view.scrollTop = 0;
    repaint(view, () => {
      wrap.innerHTML = results + (hasRows ? alertTable(data.items, st) : `<div class="duty-empty">${empty}</div>`);
      syncSelection(wrap);
      $('#bb-alerts').innerHTML = batchBarHtml('alerts');
    });
  } catch (e) {
    if (!current()) return;
    st.selected = [];
    st.rows = [];
    wrap.inert = false;
    repaint(view, () => {
      $('#bb-alerts').replaceChildren();
      wrap.innerHTML = `<div class="duty-empty" data-results tabindex="-1" role="alert">告警列表${failure(e)}，请刷新重试</div>`;
    });
  }
}

export async function vAlerts() {
  const st = App.state.alerts ??= { page: 1, pageSize: 20, level: '', status: '', keyword: '', assignedToMe: false,
    totalCount: 0, selected: [], sortKey: 'lastOccurredAt', sortDesc: true };
  const view = mountDuty('alerts', '告警', `<div id="alertWrap">
    <header class="duty-head"><div id="alertSummary"><h1>正在获取告警统计</h1></div>
      <button data-refresh>刷新列表</button>
      <p>接手只记录确认人。指派、静默和关闭不代表故障恢复。</p></header>
    <form class="alert-filters">
      <input type="search" id="f_keyword" placeholder="搜索告警标题" aria-label="告警标题" value="${esc(st.keyword)}">
      <select id="f_level" aria-label="告警等级">${options({ '': '全部等级', ...L.alert_level }, st.level)}</select>
      <select id="f_status" aria-label="告警状态">${options({ '': '全部活动告警', ...names }, st.status)}</select>
      <label><input id="f_mine" type="checkbox" ${st.assignedToMe ? 'checked' : ''} ${App.user?.id ? '' : 'disabled'}> 指派给我</label>
      <button class="primary" type="submit">查询</button><button type="button" data-reset data-focus="reset">清除筛选</button>
    </form>
    <div id="bb-alerts"></div><div id="alertRows">${loading()}</div></div>`);
  if (!view) return;
  view.querySelector('#alertRows').onchange = e => {
    if (e.target.matches('[data-sel]')) syncSelection(e.currentTarget);
  };
  const form = view.querySelector('form');
  function filter() {
    Object.assign(st, { level: $('#f_level').value, status: $('#f_status').value, assignedToMe: $('#f_mine').checked,
      keyword: $('#f_keyword').value.trim(), page: 1, selected: [] });
    view.refresh();
  }
  form.onsubmit = e => { e.preventDefault(); filter(); };
  form.onchange = e => { if (e.target.id !== 'f_keyword') filter(); };
  view.querySelector('[data-reset]').onclick = () => {
    $('#f_keyword').value = $('#f_level').value = $('#f_status').value = '';
    $('#f_mine').checked = false;
    filter();
  };
  view.addEventListener('click', e => {
    const chip = e.target.closest('[data-filter-field]');
    if (chip) {
      const { filterField: field, filterValue: value } = chip.dataset;
      if (field === 'level') $('#f_status').value = '';
      $('#f_' + field).value = chip.getAttribute('aria-pressed') === 'true' ? '' : value;
      filter();
    }
    const button = e.target.closest('button[data-action]');
    if (button) App.act('alerts', button.dataset.action, button.dataset.id);
  });
  await pollDuty(view, POLL_MS, current => Promise.all([summary(view, st, current), loadRows(view, st, current)]));
}

LOADERS.alerts = () => $('#alertWrap')?.closest('#view').refresh();
App.batchActs ??= {};
App.batchActs.alerts = [{
  t: '批量接手', primary: true, allow: r => r.status === 'open' && mayHandle(),
  confirm: ids => confirmModal(`确认接手选中的 ${ids.length} 条告警？接手后仍需核实故障是否恢复。`),
  fn: id => api(`/api/v1/admin/alerts/${id}/acknowledge`, { method: 'POST' })
}];

function detailHtml(d) {
  const owner = d.assignedTo ? `${esc(d.assignedToName || '已指派')}　${fmtDT(d.assignedAt)}` : '未指派';
  const ack = d.acknowledgedAt ? [esc(d.acknowledgedByName), fmtDT(d.acknowledgedAt)].filter(Boolean).join('　') : '无接手记录';
  const repeated = active(d.status) && Date.parse(d.lastOccurredAt) > Date.parse(d.acknowledgedAt);
  const actions = [];
  if (mayHandle()) {
    if (d.status === 'open') actions.push(action(d, 'ack', '确认接手', 'primary'));
    if (active(d.status)) actions.push(action(d, 'handle', '更新处理'));
    if (d.assignedTo) actions.push(action(d, 'unassign', '取消指派'));
    else if (App.user?.id) actions.push(action(d, 'assign-me', '指派给我'));
    if (!d.isSilenced) actions.push(action(d, 'silence', '临时静默'));
    if (active(d.status) || d.status === 'recovered') actions.push(action(d, 'close', '手动关闭'));
  }
  const entry = (k, v) => `<div><dt>${k}</dt><dd>${v}</dd></div>`;
  return `<div class="alert-context">
    <div class="duty-title">${status('alert_level', d.level)}${stage(d)}<span>${esc(category(d))}</span></div>
    <h2>${esc(d.title)}</h2>
    <p>${[d.clientHostname, d.taskName, d.businessUnitName].filter(Boolean).map(esc).join(' · ')}</p>
    <p>${esc(d.message)}</p>
    <p>最近发生 ${fmtDT(d.lastOccurredAt)}　${validCount(d.occurrenceCount) ? `累计 ${d.occurrenceCount} 次` : ''}</p>
  </div>
  <dl class="alert-evidence">
    ${entry('恢复情况', recovery(d, true))}
    ${entry('接手记录', ack + (repeated ? '　接手后仍有上报' : ''))}
    ${entry('当前负责人', owner)}
    ${entry(d.status === 'ignored' ? '忽略时间' : '关闭时间', fmtDT(d.closedAt))}
    ${entry('通知', d.isSilenced ? '静默中' : '未静默')}
    ${entry('首次发生', fmtDT(d.firstOccurredAt))}
    ${entry('处理备注', esc(d.handlingNote || '暂无备注'))}
  </dl>
  <p class="alert-note">${d.status === 'recovered' || (!active(d.status) && Number.isFinite(Date.parse(d.recoveredAt)))
    ? '服务端已记录告警恢复。备份可用性需另查验证结果。'
    : '接手只记录确认人。手动关闭或忽略不会生成恢复记录。'}</p>
  <div class="duty-actions">${actions.join('')}</div>
  ${d.metadata ? `<h3>附加信息</h3><pre class="json">${esc(prettyJson(d.metadata))}</pre>` : ''}
  <details class="fadv"><summary data-focus="identifiers">内部标识（排查用）</summary>
    <dl class="alert-evidence">${entry('去重键', esc(d.alertKey))}${entry('类别标识', esc(d.category))}</dl>
  </details>`;
}

export async function openAlertDrawer(id, viaNav = false) {
  const view = $('#view');
  if (!isCurrent(view) || view.detail || (viaNav && location.hash !== '#/alerts/' + id)) return;
  const fromList = view.dataset.duty === 'alerts';
  const trigger = view.querySelector(`[data-action="detail"][data-id="${CSS.escape(id)}"]`);
  const pos = position(view, trigger);
  const hash = '#/alerts/' + id;
  if (fromList && (!viaNav || history.state?.alertDrawer === id)) {
    App.state.alerts.returnTo = pos;
    if (!viaNav) history.pushState({ alertDrawer: id }, '', hash);
  }
  const layout = view.closest('.layout');
  openDrawer({
    title: '告警详情', wide: true, bodyHtml: loading(),
    onClose() {
      layout.inert = false;
      view.detail = null;
      if (!isCurrent(view)) return;
      resume(view, pos);
      if (fromList && location.hash === hash) {
        if (history.state?.alertDrawer === id) history.back();
        else history.replaceState(null, '', '#/alerts');
      }
    }
  });
  layout.inert = true;
  const drawer = [...document.querySelectorAll('.drawer')].at(-1);
  drawer.classList.add('alert-drawer');
  drawer.setAttribute('aria-label', '告警详情');
  drawer.addEventListener('keydown', e => {
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); closeDrawer(); }
  });
  const body = drawer.querySelector('.dbody');
  let seq = 0;
  const detail = { drawer, refresh: async () => {
    const ticket = ++seq;
    const current = () => view.detail === detail && isCurrent(view) && ticket === seq;
    let html;
    try {
      const d = await get('alerts/' + encodeURIComponent(id));
      if (!current()) return;
      if (!d?.id || d.id !== id || !d.status) throw Error('invalid alert');
      detail.data = d;
      html = detailHtml(d);
    } catch (e) {
      if (!current()) return;
      detail.data = null;
      html = `<div class="duty-empty" role="alert">告警详情${failure(e)} <button data-focus="retry" data-retry>重试</button></div>`;
    }
    if (detail.html === html) return;
    detail.html = html;
    const focused = body.contains(document.activeElement);
    const where = position(drawer), top = body.scrollTop;
    const expanded = body.querySelector('details')?.open;
    body.innerHTML = html;
    if (expanded && body.querySelector('details')) body.querySelector('details').open = true;
    body.scrollTop = top;
    if (focused) resume(drawer, where);
  } };
  view.detail = detail;
  drawer.addEventListener('click', e => {
    if (e.target.closest('[data-retry]')) detail.refresh();
    const button = e.target.closest('button[data-action]');
    if (button && detail.data) App.act('alerts', button.dataset.action, id);
  });
  await detail.refresh();
}

ACTIONS['alerts:detail'] = id => openAlertDrawer(id);

// 确认、指派和改变处理状态分别调用原端点。以写入后的读回结果更新两处界面。
const pending = new Set();
async function update(view, id, path, body, message) {
  if (!mayHandle() || !isCurrent(view) || pending.has(id)) return;
  pending.add(id);
  try {
    await api(`/api/v1/admin/alerts/${id}/${path}`, { method: 'POST', body });
    toast(message, 'ok');
  } catch (e) {
    if (e.status !== 409) throw e;
    toast('告警状态已变化，请核对最新记录', 'err');
  } finally {
    pending.delete(id);
    if (isCurrent(view)) await view.refresh();
  }
}
ACTIONS['alerts:ack'] = id => update($('#view'), id, 'acknowledge', undefined, '已确认接手，请继续核对恢复情况');
ACTIONS['alerts:assign-me'] = id => {
  if (App.user?.id) return update($('#view'), id, 'assign', { assignedTo: App.user.id }, '已指派给我');
};
ACTIONS['alerts:unassign'] = id => update($('#view'), id, 'assign', { assignedTo: null }, '已取消指派');
ACTIONS['alerts:handle'] = id => {
  const view = $('#view');
  formModal('更新处理记录', [
    { name: 'status', label: '目标状态', type: 'select', options: [{ v: 'in_progress', t: '处理中' }, { v: 'ignored', t: '忽略' }],
      hint: '首次处理会同时记录接手。忽略将结束本条告警，不会记录故障恢复。' },
    { name: 'note', label: '处理备注', type: 'textarea', hint: '填写后替换原备注' }
  ], v => update(view, id, 'handle', { status: v.status, note: v.note || null }, '处理状态已更新'), '提交');
};
ACTIONS['alerts:close'] = id => {
  const view = $('#view');
  formModal('手动关闭告警', [{ name: 'note', label: '关闭说明', type: 'textarea',
    hint: '关闭仅结束告警记录，不会写入恢复时间。填写说明会替换原备注。' }],
    v => update(view, id, 'close', { note: v.note || null }, '已关闭告警记录'), '确认关闭');
};
ACTIONS['alerts:silence'] = id => {
  const view = $('#view');
  const d = view.detail?.data;
  const scope = d?.clientId ? '按客户端前缀' : d?.taskId ? '按任务前缀' : '按当前告警键';
  formModal('创建临时静默', [
    { name: 'hours', label: '静默时长（小时）', type: 'number', value: 2, required: true,
      hint: `1 至 720 小时。${scope}匹配，可能影响多条告警的通知。` },
    { name: 'reason', label: '原因', type: 'text', placeholder: '例如周六维护窗口' }
  ], v => update(view, id, 'silence', { hours: Number(v.hours), reason: v.reason || null }, '静默规则已创建，请核对通知状态'),
  '创建静默', { validate: v => Number.isInteger(+v.hours) && +v.hours >= 1 && +v.hours <= 720 ? null : '请输入 1 至 720 的整数小时' });
};
