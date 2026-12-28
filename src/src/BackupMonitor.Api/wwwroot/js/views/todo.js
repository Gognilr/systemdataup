import { api } from '../api.js';
import { App, ACTIONS, LOADERS } from '../state.js';
import { $, esc, L, fmtDT, pagerHtml, confirmModal, toast } from '../ui.js';
import { loading } from '../app.js';
import { can, isCurrent, mountDuty, pollDuty, repaint, failure } from '../duty.js';

const POLL_MS = 30000;
const groups = [
  ['criticalAlerts', '严重告警', 'alerts', 'alerts.read'],
  ['missedBackups', '备份超窗', 'alerts', 'alerts.read'],
  ['problematicTasks', '预检异常', 'tasks', 'tasks.read'],
  ['readyRestores', '恢复就绪', 'restores', 'backups.download'],
  ['pendingApprovalClients', '等待审批', 'clients', 'clients.read'],
  ['recentAutoEnrollments', '自动登记', 'clients', 'clients.read']
];

const link = (hash, text) => `<a class="button small" href="#/${esc(hash)}">${text}</a>`;
function action(view, name, id, text, primary = false) {
  return `<button class="small${primary ? ' primary' : ''}" data-view="${view}" data-action="${name}" data-id="${esc(id)}">${text}</button>`;
}

function item(key, r) {
  const buttons = [];
  let title, detail, when;
  const alert = key === 'criticalAlerts' || key === 'missedBackups';
  if (alert) {
    title = r.title || r.taskName;
    detail = [r.clientHostname, r.taskName, r.message].filter(Boolean).map(esc).join(' · ');
    when = `最近发生 ${fmtDT(r.lastOccurredAt)}`;
    if (r.occurrenceCount != null) when += ` · 累计 ${esc(r.occurrenceCount)} 次`;
    if (r.taskId && can('tasks.read')) buttons.push(link('tasks/' + r.taskId, '查看任务'));
    if (can('alerts.read')) buttons.push(action('alerts', 'detail', r.id, '告警详情'));
    if (r.status === 'open' && can('alerts.handle')) buttons.push(action('alerts', 'ack', r.id, '确认接手', true));
  } else if (key === 'problematicTasks') {
    title = r.name;
    detail = [r.clientHostname, L.precheck[r.lastPrecheckStatus] || r.lastPrecheckStatus].filter(Boolean).map(esc).join(' · ');
    when = `最近扫描 ${fmtDT(r.lastScanAt)} · 最近成功 ${fmtDT(r.lastSuccessAt)}`;
    if (can('tasks.read')) buttons.push(link('tasks/' + r.id, '查看任务'));
    if (can('tasks.manage')) buttons.push(action('tasks', 'edit', r.id, '编辑任务'));
  } else if (key === 'readyRestores') {
    title = r.backupSetCode || r.id;
    detail = `申请人 ${esc(r.requestedByName || '未知')} · 再次签发将使旧链接失效`;
    when = `申请于 ${fmtDT(r.requestedAt)}`;
    if (can('backups.download')) buttons.push(link('restores/' + r.id, '核对恢复单'), action('restores', 'token', r.id, '签发链接'));
  } else {
    const pending = key === 'pendingApprovalClients';
    title = [r.displayName, r.hostname].filter(Boolean).join(' · ');
    detail = pending ? '审批通过后签发 mTLS 证书' : `近 7 天自动登记 · 最近心跳 ${fmtDT(r.lastHeartbeatAt)}`;
    when = `登记于 ${fmtDT(r.createdAt)}`;
    if (can('clients.read')) buttons.push(link('clients/' + r.id, '查看客户端'));
    if (can('clients.manage')) buttons.push(pending ? action('clients', 'approve', r.id, '审批') : action('clients', 'confirm-enrollment', r.id, '确认登记'));
  }
  return `<div class="duty-item" data-row-key="${esc(r.id)}">
    <div class="duty-object"><strong>${esc(title || '未命名')}</strong><span>${detail}</span></div>
    <span class="duty-time">${when}</span><div class="duty-actions">${buttons.join('') || '只读'}</div>
  </div>`;
}

// 服务端每类只给一段预览。翻页和批量只作用于这段可见数据。
function paint(view, st, summary) {
  const total = groups.reduce((n, [key]) => n + summary[key].count, 0);
  const alerts = summary.criticalAlerts.count + summary.missedBackups.count;
  const visible = groups.filter(([key]) => !st.group || st.group === key);
  const count = st.group ? summary[st.group].count : total;
  const rows = visible.flatMap(([key]) => summary[key].items.map(row => ({ key, row })));
  st.totalCount = rows.length;
  st.page = Math.min(st.page, Math.max(1, Math.ceil(rows.length / st.pageSize)));
  const page = rows.slice((st.page - 1) * st.pageSize, st.page * st.pageSize);
  const sections = [];
  for (const [key, label, target, permission] of visible) {
    const group = summary[key];
    const items = page.filter(x => x.key === key).map(x => x.row);
    const more = group.count > group.items.length;
    if (!items.length && !(more && !group.items.length)) continue;
    const tools = [];
    if (can('clients.manage') && items.length > 1) {
      const ids = items.map(r => r.id).join(',');
      if (key === 'pendingApprovalClients') tools.push(action('todo', 'approve-all', ids, `审批本页 ${items.length} 台`));
      if (key === 'recentAutoEnrollments') tools.push(action('todo', 'confirm-enrollments', ids, `确认本页 ${items.length} 台`));
    }
    if (more && can(permission)) tools.push(`<a href="#/${target}">前往${({ clients: '客户端', tasks: '任务', alerts: '告警', restores: '恢复' })[target]}列表 ›</a>`);
    sections.push(`<section class="duty-block" data-group="${key}">
      <header><h2>${label} <span>${group.count}</span></h2>
      ${more ? `<small>仅提供 ${group.items.length} 条预览</small>` : ''}
      <div class="duty-actions">${tools.join('')}</div></header>
      ${items.map(r => item(key, r)).join('')}</section>`);
  }
  const hint = alerts ? `${alerts} 条告警待接手` : '';
  repaint(view, () => {
    $('#todoHeadline').textContent = total ? `${total} 项待办` : '暂无待办';
    $('#todoHint').textContent = hint;
    $('#todoHint').dataset.urgent = String(!!alerts);
    $('#todoTime').textContent = `获取于 ${fmtDT(new Date())}`;
    for (const option of $('#f_group').options) {
      const n = option.value ? summary[option.value].count : total;
      option.textContent = `${option.dataset.label}（${n}）`;
    }
    $('#todoRows').innerHTML = `<div class="duty-results" data-results tabindex="-1">
      <span>${count > rows.length ? `共 ${count} 项，以下分页仅含预览` : '按风险优先排列'}</span>
      ${rows.length ? pagerHtml('todo', st) : ''}</div>
      ${sections.join('') || `<div class="duty-empty">${st.group ? '当前类别没有待办' : '当前没有待处理事项'}</div>`}`;
  });
}

export async function vTodo() {
  const st = App.state.todo ??= { page: 1, pageSize: 10, group: '' };
  const options = [['', '全部类别'], ...groups].map(([k, label]) =>
    `<option value="${k}" data-label="${label}" ${st.group === k ? 'selected' : ''}>${label}</option>`);
  const view = mountDuty('todo', '待办', `<div id="todoWrap">
    <header class="duty-head"><div class="duty-title"><h1 id="todoHeadline">正在获取待办</h1>
      <strong id="todoHint" role="status"></strong></div>
      <div class="duty-tools"><span id="todoTime"></span><select id="f_group" aria-label="待办类别">${options.join('')}</select>
      <button data-refresh>刷新列表</button></div>
      <p>确认接手后，告警从待办移出。${can('alerts.read') ? '<a href="#/alerts">前往告警页核对恢复情况 ›</a>' : '恢复情况需另行核实。'}</p>
    </header><div id="todoRows">${loading()}</div></div>`);
  if (!view) return;
  let data;
  const pending = new Set();
  $('#f_group').onchange = e => {
    st.group = e.target.value;
    st.page = 1;
    if (data) paint(view, st, data);
    else view.refresh();
  };
  view.addEventListener('click', async e => {
    const button = e.target.closest('button[data-action]');
    if (!button) return;
    const { view: target, action: name, id } = button.dataset;
    const key = [target, name, id].join('/');
    if (pending.has(key)) return;
    pending.add(key);
    button.setAttribute('aria-busy', 'true');
    try {
      await App.act(target, name, id);
      if (target !== 'alerts' && target !== 'tasks' && isCurrent(view)) await view.refresh();
    } finally {
      pending.delete(key);
      button.removeAttribute('aria-busy');
    }
  });
  await pollDuty(view, POLL_MS, async active => {
    try {
      const next = await api('/api/v1/admin/reports/todo-summary', { signal: AbortSignal.timeout(15000) });
      if (!active()) return;
      for (const [key] of groups) {
        const group = next?.[key];
        if (!Number.isSafeInteger(group?.count) || !Array.isArray(group.items) ||
          group.count < group.items.length || group.items.some(r => !r?.id)) throw Error('invalid todo');
      }
      data = next;
      paint(view, st, data);
    } catch (e) {
      if (!active()) return;
      data = null;
      repaint(view, () => {
        $('#todoHeadline').textContent = '待办未核实';
        $('#todoHint').textContent = failure(e);
        $('#todoTime').textContent = '';
        for (const o of $('#f_group').options) o.textContent = o.dataset.label;
        $('#todoRows').innerHTML = '<div class="duty-empty">请检查访问权限或刷新列表重试</div>';
      });
    }
  });
}
LOADERS.todo = () => $('#todoWrap')?.closest('#view').refresh();

/* 批量审批只处理当前列出的这一批（服务端预览上限 20 条），处理完刷新后下一批自然补位。
   不在浏览器里另拉一遍分页客户端列表——那正是待办改走服务端聚合要甩掉的东西：
   界面看到的和服务端认定的不能是两份口径。
   这里直接调审批接口而不复用 clients:approve，是因为后者每台都要弹一次确认框，
   批量的意义就是只确认一次。 */
ACTIONS['todo:approve-all'] = async idList => {
  const ids = String(idList || '').split(',').filter(Boolean);
  if (!ids.length) return;
  if (!await confirmModal(`审批通过这 ${ids.length} 台客户端并为其签发 mTLS 证书？`)) return;
  // 一台失败（比如注册请求已被别人处理掉）不该中断整批，逐台记账最后一次性汇报。
  let ok = 0, fail = 0;
  for (const id of ids) {
    try { await api(`/api/v1/admin/clients/${id}/approve`, { method: 'POST' }); ok++; }
    catch (e) { fail++; }
  }
  toast(`已审批 ${ok} 台${fail ? `，失败 ${fail} 台` : ''}`, fail ? 'err' : 'ok');
};

/* 批量确认自动登记。与批量审批不同，这里不弹确认框——它不改变任何东西，
   只是把「我看过了」记下来，而逐台点确认正是这个页面要省掉的动作。 */
ACTIONS['todo:confirm-enrollments'] = async idList => {
  const ids = String(idList || '').split(',').filter(Boolean);
  if (!ids.length) return;
  let ok = 0, fail = 0;
  for (const id of ids) {
    try { await api(`/api/v1/admin/clients/${id}/confirm-enrollment`, { method: 'POST' }); ok++; }
    catch (e) { fail++; }
  }
  toast(`已确认 ${ok} 台${fail ? `，失败 ${fail} 台` : ''}`, fail ? 'err' : 'ok');
};
