/* 备份集列表、版本详情及管理动作 */
import { api } from '../api.js';
import { App, ACTIONS, LOADERS } from '../state.js';
import { $, esc, fmtBytes, tableHtml, pagerHtml, skeleton, emptyState, batchBarHtml, actMenu,
  toast, errToast, confirmModal, formModal } from '../ui.js';
import { loading } from '../app.js';
import { can, isCurrent, mountDuty, repaint, failure } from '../duty.js';
import { read, count, bytes, date, stamp, badge, stage, field, options, checkPage, unavailable, markRead } from '../archive.js';

const names = { available: '已入库', verifying: '入库校验中', verification_failed: '复查失败',
  quarantined: '已隔离', recycle_bin: '回收站', deleted: '已删除' };
const manage = () => can('backups.manage');
const removable = r => ['available', 'verifying', 'verification_failed', 'quarantined'].includes(r.status) && r.locked === false;
const activeCheck = r => r.verifyingSince != null;
const code = r => esc(r.backupSetCode || r.id);
const unit = r => esc(r.businessUnitName || r.businessUnitId || '单元未提供');

function currentState(r) {
  const tone = { available: 'ok', verifying: 'busy', verification_failed: 'err',
    quarantined: 'wait', recycle_bin: 'off', deleted: 'mut' }[r.status];
  return badge(tone || 'mut', names[r.status] || '状态未知')
    + (activeCheck(r) ? ' ' + badge('busy', '复查中') : '');
}

function advice(r, detail = false) {
  if (activeCheck(r)) return '等待复查结果';
  switch (r.status) {
    case 'available':
      if (r.sizeSuspicious) return '先核对文件规模';
      return detail ? '请核对下方文件记录' : '校验结果未知 · 查看详情';
    case 'verifying': return '等待入库校验';
    case 'verification_failed': return '核对失败文件或改选版本';
    case 'quarantined': return '核实隔离原因后再处理';
    case 'recycle_bin': return '还原后请重新校验';
    case 'deleted': return '请改选其他版本';
    default: return '请刷新核实状态';
  }
}

function actions(r, detail = false) {
  const button = (act, text, cls = '') =>
    `<button class="${detail ? '' : 'small'} ${cls}" data-ui-action="act" data-view="backups" data-action="${act}" data-id="${esc(r.id)}">${text}</button>`;
  const main = [], more = [];
  if (r.status === 'available' && can('backups.download'))
    main.push(button('restore', detail ? '发起恢复' : '申请恢复', activeCheck(r) || r.sizeSuspicious ? '' : 'primary'));
  if (manage()) {
    if (['available', 'verification_failed'].includes(r.status) && !activeCheck(r))
      (r.status === 'verification_failed' ? main : more).push(button('verify', '重新校验'));
    if (r.locked) more.push(button('unlock', '解锁'));
    else if (r.status === 'available') more.push(button('lock', '锁定'));
    if (r.status === 'available' || r.status === 'verification_failed') more.push(button('quarantine', '隔离', 'danger'));
    if (r.status === 'quarantined') main.push(button('unquarantine', '解除隔离'));
    if (r.status === 'recycle_bin') {
      main.push(button('restore-recycled', '还原', 'primary'));
      if (r.locked === false) more.push(button('purge', '立即彻底删除', 'danger'));
    } else if (removable(r)) more.push(button('recycle', '删除', 'danger'));
  }
  return `<div class="duty-actions">${main.join('')}${detail ? more.join('') : actMenu(more, '更多操作 ' + r.backupSetCode)}</div>`;
}

function versions(rows, st, taskId = '') {
  if (!rows.length) return '<div class="duty-empty">该任务下没有匹配的备份集</div>';
  const sort = (k, label) => {
    const active = st.sortKey === k;
    return `<th aria-sort="${active ? st.sortDesc ? 'descending' : 'ascending' : 'none'}">
      <button data-ui-action="sort" data-sort-key="backups" data-sort-column="${k}" data-focus="sort-${esc(taskId)}-${k}">${label} ${active ? st.sortDesc ? '↓' : '↑' : '↕'}</button></th>`;
  };
  const all = manage() ? `<th class="tsel"><input type="checkbox" data-selall="backups" data-focus="all-${esc(taskId)}" aria-label="全选此表"></th>` : '';
  return `<table aria-label="备份版本" class="archive-table"><thead><tr>${all}
    <th>任务 / 业务单元</th>${sort('backupSetCode', '备份集编号')}${sort('backupBusinessTime', '业务时间')}
    ${sort('status', '当前状态')}${sort('totalBytes', '大小')}${sort('retentionUntil', '保留至')}<th>操作</th>
    </tr></thead><tbody>${rows.map(r => `<tr data-row-key="${esc(r.id)}">
    ${manage() ? `<td class="tsel"><input type="checkbox" data-sel="${esc(r.id)}" data-selkey="backups" aria-label="选择 ${code(r)}" ${st.selected.includes(r.id) ? 'checked' : ''}></td>` : ''}
    <td><b>${esc(r.taskName || '任务未知')}</b><span class="sub">${unit(r)} · ${esc(r.applicationName || '应用未知')}</span></td>
    <td><a class="mono" href="#/backups/${esc(r.id)}">${code(r)}</a><span class="sub">${esc(r.clientHostname || '客户端未知')}</span></td>
    <td>${stamp(r.backupBusinessTime)}<span class="sub">上传 ${stamp(r.uploadedAt)}</span></td>
    <td>${currentState(r)}<span class="sub">${advice(r)}</span></td>
    <td>${bytes(r.totalBytes)}<span class="sub">${count(r.totalFiles) ? r.totalFiles + ' 个文件' : '文件数未知'}${r.sizeSuspicious ? ' · <strong class="cell-warn">大小可疑</strong>' : ''}</span></td>
    <td>${stamp(r.retentionUntil)}${r.locked ? '<span class="sub">已锁定</span>' : ''}</td>
    <td>${actions(r)}</td></tr>`).join('')}</tbody></table>`;
}

function groupHtml(g, st, contents = '') {
  const alert = !st.status && g.notAvailableCount > 0;
  const n = x => count(x) ? x : '未知';
  return `<details class="bsgroup${alert ? ' has-work' : ''}" data-task-id="${esc(g.taskId)}" ${st.openTasks.includes(g.taskId) ? 'open' : ''}>
    <summary data-focus="task-${esc(g.taskId)}">
      <span class="bsg-title">${esc(g.taskName || '任务未知')}</span>
      <span class="bsg-sub">${esc(g.clientHostname)} · ${esc(g.applicationName)}</span>
      <span class="bsg-meta">
        ${st.status ? '' : `<span class="bsg-alarm">${n(g.notAvailableCount)} 份不可用</span>`}
        <span>${n(g.businessUnitCount)} 个业务单元</span><span>${n(g.backupSetCount)} 份备份</span>
        <span>${bytes(g.totalBytes)}</span>
        <span>最新${g.latestBusinessTime ? '业务时间 ' + date(g.latestBusinessTime) : '上传 ' + date(g.latestUploadedAt)}</span>
      </span>
    </summary><div class="bsg-body monitor-table" data-group-body>${contents}</div></details>`;
}

function query(st, taskId) {
  const q = new URLSearchParams({ page: taskId ? 1 : st.page, pageSize: taskId ? 200 : st.pageSize,
    sortBy: st.sortKey, sortDescending: st.sortDesc });
  if (st.status) q.set('status', st.status);
  if (st.keyword) q.set('keyword', st.keyword);
  if (taskId) q.set('taskId', taskId);
  return q;
}

// 批量目标限于当前页展开且读回的行，不能沿用上次查询的锁定状态。
function syncBatch(view, st) {
  view.querySelectorAll('.act-menu summary:not([data-focus])').forEach(el => {
    el.dataset.focus = 'menu-' + el.closest('tr').dataset.rowKey;
  });
  const boxes = [...view.querySelectorAll('[data-sel]')];
  st.selected = boxes.filter(el => el.checked && !el.closest('details:not([open])')).map(el => el.dataset.sel);
  view.querySelectorAll('[data-selall]').forEach(all => {
    const items = [...all.closest('table').querySelectorAll('[data-sel]')];
    all.checked = items.every(el => el.checked);
    all.indeterminate = !all.checked && items.some(el => el.checked);
  });
  view.querySelector('#bb-backups').innerHTML = batchBarHtml('backups');
}

async function groupRows(st, taskId) {
  try {
    const data = checkPage(await read('backups?' + query(st, taskId)));
    if (data.items.some(r => r.taskId !== taskId)) throw Error();
    return { items: data.items, html: versions(data.items, st, taskId)
      + (data.totalCount > data.items.length ? `<p>共 ${data.totalCount} 份，按当前排序显示前 ${data.items.length} 份。可按编号查询或切换平铺。</p>` : '') };
  } catch (e) {
    return { items: [], html: unavailable('任务明细', e) };
  }
}

async function summary(view, st, current) {
  const root = view.querySelector('#backup-summary-chips');
  let html;
  try {
    const { byStatus } = await read('reports/backup-summary');
    if (!Array.isArray(byStatus) || byStatus.some(x => !x?.value || !count(x.count))) throw Error();
    html = byStatus.map(x => `<button class="filter-chip" data-focus="chip-${esc(x.value)}" data-filter-value="${esc(x.value)}"
      aria-pressed="${st.status === x.value}">${esc(names[x.value] || x.value)} <strong>${x.count}</strong></button>`).join('') || '无统计记录';
  } catch (e) { html = '统计' + failure(e); }
  if (current()) repaint(view, () => { root.innerHTML = html; }, false);
}

async function list(view, st, current) {
  const wrap = view.querySelector('#vwrap');
  const scope = JSON.stringify([st.grouped, st.status, st.keyword]);
  if (view.scope !== scope) {
    view.scope = scope;
    st.rows = [];
    repaint(view, () => {
      wrap.innerHTML = loading();
      view.querySelector('#bb-backups').replaceChildren();
    }, false);
  }
  const key = st.grouped ? 'taskId' : 'id';
  let html, rows = [];
  try {
    const data = checkPage(await read((st.grouped ? 'backups/groups?' : 'backups?') + query(st)), key);
    if (!current()) return;
    st.totalCount = data.totalCount;
    const results = `<div class="duty-results" data-results tabindex="-1">
      ${st.grouped ? '按任务归拢 · 展开查看版本与复查状态' : '按版本平铺 · 点击编号查看文件校验记录'}
      ${st.keyword ? ' · 编号含 ' + esc(st.keyword) : ''}${pagerHtml('backups', st)}</div>`;
    let body;
    if (!data.items.length) {
      body = data.totalCount ? '<div class="duty-empty">本页已无记录，请返回上一页</div>' :
        st.keyword || st.status ? emptyState('filter', { key: 'backups', title: '没有匹配的备份集' })
          : emptyState('first', { title: '暂无备份集', sub: '当前范围不含回收站和已删除版本' });
    } else if (st.grouped) {
      // 先读回已展开任务，再一次性还原滚动位置及行内焦点。
      const groups = await Promise.all(data.items.map(async g => {
        if (!st.openTasks.includes(g.taskId)) return groupHtml(g, st);
        const part = await groupRows(st, g.taskId);
        if (!current()) return '';
        rows.push(...part.items);
        return groupHtml(g, st, part.html);
      }));
      body = groups.join('');
    } else {
      rows = data.items;
      body = `<div class="monitor-table">${versions(rows, st)}</div>`;
    }
    if (!current()) return;
    html = results + body;
    markRead(view);
  } catch (e) {
    if (!current()) return;
    html = unavailable('备份集', e, view.lastRead);
  }
  repaint(view, () => {
    st.rows = rows;
    wrap.innerHTML = html;
    syncBatch(view, st);
    for (const group of wrap.querySelectorAll('.bsgroup')) group.ontoggle = async () => {
      if (!current() || !group.isConnected) return;
      const taskId = group.dataset.taskId;
      const body = group.querySelector('[data-group-body]');
      if (!group.open) {
        st.openTasks = st.openTasks.filter(id => id !== taskId);
        body.replaceChildren();
        st.rows = st.rows.filter(x => x.taskId !== taskId);
        syncBatch(view, st);
        return;
      }
      if (body.childNodes.length) return;
      if (!st.openTasks.includes(taskId)) st.openTasks.push(taskId);
      body.innerHTML = skeleton(3);
      const pending = body.firstChild;
      const part = await groupRows(st, taskId);
      if (!current() || !pending.isConnected || !group.open) return;
      st.rows.push(...part.items);
      body.innerHTML = part.html;
      syncBatch(view, st);
    };
  });
}

function attachRefresh(view, load) {
  view.dataset.preserveActionFocus = '';
  const refresh = view.querySelector('[data-refresh]');
  let seq = 0;
  view.refresh = async () => {
    if (!isCurrent(view)) return;
    const ticket = ++seq;
    const current = () => isCurrent(view) && ticket === seq;
    refresh.setAttribute('aria-busy', 'true');
    try { await load(current); }
    finally { if (current()) refresh.removeAttribute('aria-busy'); }
  };
  refresh.onclick = view.refresh;
  view.addEventListener('click', e => { if (e.target.closest('[data-retry]')) view.refresh(); });
  LOADERS.backups = view.refresh;
  return view.refresh();
}

export async function vBackups() {
  if (location.hash !== '#/backups') return;
  const st = App.state.backups ??= { page: 1, pageSize: 20, status: '', keyword: '', draft: '', totalCount: 0,
    sortKey: 'uploadedAt', sortDesc: true, grouped: true, openTasks: [], selected: [], rows: [] };
  const view = mountDuty('backups', '备份集', `
    <section class="duty-head">
      <div class="duty-title"><h1>备份集</h1><span>全库</span><div id="backup-summary-chips" class="duty-tools">正在读取统计…</div></div>
      <div class="duty-tools"><span data-read></span><button data-refresh>刷新</button></div>
    </section>
    <form id="backup-filters" class="duty-tools">
      <select id="f_status" aria-label="备份集状态"><option value="">全部在库版本</option>${options(names)}</select>
      <input id="f_kw" type="search" aria-label="备份集编号" placeholder="搜索备份集编号" value="${esc(st.draft)}">
      <button class="primary" type="submit">查询</button><button type="reset">清空</button>
      <div class="spacer"></div>
      <button type="button" id="f_group"></button><button type="button" id="f_recycle"></button>
    </form>
    <div id="bb-backups"></div><div id="vwrap">${loading()}</div>`);
  const form = $('#backup-filters'), input = $('#f_kw'), select = $('#f_status');
  select.value = st.status;
  function apply(status, keyword = st.keyword) {
    if (status === 'recycle_bin' && st.status !== status) {
      st.groupedBeforeRecycle = st.grouped;
      st.grouped = false;
    } else if (st.status === 'recycle_bin' && status !== st.status) st.grouped = st.groupedBeforeRecycle;
    select.value = st.status = status;
    st.keyword = keyword;
    st.page = 1;
    st.selected = [];
    view.refresh();
  }
  input.oninput = () => { st.draft = input.value; };
  form.onsubmit = e => { e.preventDefault(); apply(select.value, st.draft = input.value = input.value.trim()); };
  form.onreset = e => { e.preventDefault(); input.value = st.draft = ''; apply('', ''); };
  select.onchange = () => apply(select.value);
  $('#f_group').onclick = () => { st.grouped = !st.grouped; apply(st.status); };
  $('#f_recycle').onclick = () => apply(st.status === 'recycle_bin' ? '' : 'recycle_bin');
  $('#backup-summary-chips').onclick = e => {
    const value = e.target.closest('[data-filter-value]')?.dataset.filterValue;
    if (value) apply(value === st.status ? '' : value);
  };
  view.addEventListener('change', e => {
    if (!e.target.matches('[data-sel],[data-selall]')) return;
    e.stopPropagation();
    if (e.target.matches('[data-selall]'))
      e.target.closest('table').querySelectorAll('[data-sel]').forEach(el => { el.checked = e.target.checked; });
    syncBatch(view, st);
  });
  // 在本次点击内定位，不能等异步 toggle 再把已越界的末行菜单移回视口。
  view.addEventListener('click', e => {
    const trigger = e.target.closest('.act-menu > summary');
    if (!trigger) return;
    e.preventDefault();
    const menu = trigger.parentElement;
    menu.open = !menu.open;
    if (!menu.open) return;
    const box = menu.getBoundingClientRect(), bounds = view.getBoundingClientRect();
    const height = menu.querySelector('.act-menu-pop').offsetHeight + 8;
    menu.toggleAttribute('data-above', bounds.bottom - box.bottom < height && box.top - bounds.top >= height);
  });
  function closeMenu(menu) {
    menu.open = false;
    menu.querySelector('summary').focus({ preventScroll: true });
  }
  view.addEventListener('keydown', e => {
    const menu = e.target.closest('.act-menu[open]');
    if (e.key === 'Escape' && menu) { e.stopPropagation(); closeMenu(menu); }
  });
  view.addEventListener('click', e => {
    if (e.target.closest('[data-clearfilter]')) { e.stopPropagation(); form.reset(); }
    const menu = e.target.closest('.act-menu[open]');
    if (menu && e.target.closest('button')) closeMenu(menu);
  });
  return attachRefresh(view, async current => {
    $('#f_group').textContent = st.grouped ? '平铺全部备份集' : '按任务归拢';
    $('#f_recycle').textContent = st.status === 'recycle_bin' ? '返回在库版本' : '回收站';
    await Promise.all([summary(view, st, current), list(view, st, current)]);
  });
}

/* ── 批量：删除 / 还原 / 彻底删除 ──
   逐条点 36 次不是一个可用的做法。选中行之后工具条变形出现这三个按钮，
   服务端逐条执行、逐条报账——一份被锁定不该让另外 35 份也做不成。 */

/* 调批量端点，把「哪几条没做成、为什么」说清楚。
   36 份里 5 份因为同一个原因失败，报 5 行同样的话没有意义，所以按原因归并计数。 */
async function runBackupBatch(url, ids, label) {
  let d;
  try {
    d = await api(url, { method: 'POST', body: { backupSetIds: ids } });
  } catch (e) {
    // 整个请求就没成（超出单批上限、没权限、断网）。这时外层只会说一句
    // 「失败 N」，原因得由这里说出来，否则人拿不到任何可以据以行动的信息。
    errToast(e);
    return { ok: 0, fail: ids.length };
  }
  if (!count(d?.successCount) || !Array.isArray(d.failed) || d.successCount + d.failed.length !== ids.length) {
    toast('批量回执不完整，请刷新核对各版本', 'err');
    return { ok: 0, fail: ids.length };
  }
  const failed = d.failed;
  if (failed.length) {
    const byMsg = new Map();
    for (const f of failed) byMsg.set(f.message, (byMsg.get(f.message) || 0) + 1);
    toast(`${label}：${failed.length} 份没做成 —— `
      + [...byMsg].map(([m, n]) => `${m}（${n} 份）`).join('；'), 'err');
  }
  return { ok: d.successCount || 0, fail: failed.length };
}

/* 要求手输份数的确认框。这是这套系统里唯一一个真会让数据消失的按钮，
   一批几十份的误点代价是单条的几十倍，多这一道门槛值这个钱；
   其余批量动作（删进回收站、还原）都可撤销，保持普通确认，不堆流程。 */
function confirmTypedCount(title, bodyHtml, expected, okText) {
  return new Promise(resolve => {
    let settled = false;
    const settle = v => { if (settled) return; settled = true; resolve(v); };
    const ov = formModal(title, [
      { name: 'notice', type: 'static', html: bodyHtml },
      { name: 'typed', label: `请输入份数 ${expected} 以确认`, type: 'text', required: true, placeholder: String(expected) }
    ], async v => {
      if (String(v.typed).trim() !== String(expected))
        throw new Error(`输入的份数与选中的对不上（应为 ${expected}），没有删除任何东西`);
      settle(true);
    }, okText);
    // 关掉窗口（点空白、关闭按钮、Esc）都算取消。不落定的话调用方会永久挂起。
    ov.addEventListener('bm:dismiss', () => settle(false));
  });
}

async function confirmBatchPurge(ids) {
  const st = App.state.backups;
  const picked = (st.rows || []).filter(r => ids.includes(r.id));
  const bytes = picked.reduce((a, r) => a + (r.totalBytes || 0), 0);
  // 容量只在这一批的行都还在手上时才报——报一个算漏了的数比不报更糟。
  const size = picked.length === ids.length && picked.every(r => count(r.totalBytes)) ? `，合计 <b>${esc(fmtBytes(bytes))}</b>` : '';
  return confirmTypedCount('彻底删除备份集',
    `<p style="line-height:1.7">选中 <b>${esc(ids.length)}</b> 份备份集${size}。<br>
     磁盘上的备份文件会被真正删掉，<b>删完无法找回</b>，也不再占用仓库空间。</p>`,
    ids.length, '彻底删除');
}

App.batchActs = App.batchActs || {};
/* allow 与单行按钮同一个判据：回收站里的行给「还原 / 彻底删除」，
   其余给「删除」，被锁定的一律不给——两处判据一旦分家，批量条上亮着的按钮
   点下去只会换来一句 409。 */
App.batchActs.backups = [
  { t: '删除（移入回收站）', danger: true, bulk: true,
    allow: removable,
    why: '所选备份集都不能删除（已在回收站/已删除，或已被锁定）',
    confirm: ids => confirmModal(`把这 ${ids.length} 份备份集移进回收站？到期前都可以还原，到期后才真正从磁盘删除。`),
    fn: ids => runBackupBatch('/api/v1/admin/backups/recycle-batch', ids, '移入回收站') },
  { t: '还原', primary: true, bulk: true,
    allow: r => r.status === 'recycle_bin',
    why: '只有回收站里的备份集才能还原',
    confirm: ids => confirmModal(`把这 ${ids.length} 份备份集从回收站还原？还原后请重新校验。`),
    fn: ids => runBackupBatch('/api/v1/admin/backups/restore-from-recycle-bin-batch', ids, '还原') },
  { t: '彻底删除', danger: true, bulk: true,
    allow: r => r.status === 'recycle_bin' && r.locked === false,
    why: '只有回收站里的备份集才能彻底删除（先删进回收站，再决定要不要真删）',
    confirm: ids => confirmBatchPurge(ids),
    fn: ids => runBackupBatch('/api/v1/admin/backups/purge-batch', ids, '彻底删除') }
];

async function copyPath(path) {
  if (!path) return;
  try {
    await navigator.clipboard.writeText(path);
    toast('路径已复制，粘到资源管理器地址栏就能打开', 'ok');
  } catch {
    // 非安全上下文（http 访问）下 clipboard API 不可用，退回选中让人自己复制
    toast('浏览器不允许自动复制，请手动选中路径复制', 'err');
  }
}

const writeActions = {
  unlock: ['解除保留锁？', '已解锁'],
  verify: ['加入 SHA-256 复查队列？复查期间请等待最新结果。', '已加入复查队列'],
  unquarantine: ['解除隔离？该版本将重新开放恢复申请，请复查文件完整性。', '已解除隔离'],
  recycle: ['移进回收站？到期前可申请还原，到期后将清理磁盘文件。', '已移入回收站'],
  'restore-recycled': ['从回收站还原？如已重新备份可能发生冲突。还原后请重新校验。', '已还原', 'restore-from-recycle-bin'],
  purge: ['立即彻底删除？磁盘上的备份文件将被删除，无法找回。', '已彻底删除']
};

function selectedVersion(view, id) {
  if (!isCurrent(view) || view.dataset.duty !== 'backups') return;
  return view.version || App.state.backups?.rows.find(r => r.id === id);
}

async function change(view, id, path, body, message) {
  await api(`/api/v1/admin/backups/${id}/${path}`, { method: 'POST', body });
  if (!isCurrent(view)) return;
  toast(message, 'ok');
  await view.refresh();
}

for (const [act, [question, message, path]] of Object.entries(writeActions)) {
  ACTIONS['backups:' + act] = async id => {
    const view = $('#view'), r = selectedVersion(view, id);
    if (!manage() || r?.id !== id) return;
    if (await confirmModal(`${r.backupSetCode || id} · ${r.businessUnitName || r.taskName}　${question}`))
      await change(view, id, path || act, undefined, message);
  };
}

for (const act of ['lock', 'quarantine']) {
  ACTIONS['backups:' + act] = id => {
    const view = $('#view'), r = selectedVersion(view, id);
    if (!manage() || r?.id !== id) return;
    const lock = act === 'lock', label = lock ? '锁定' : '隔离';
    const fields = [{ name: 'reason', label: label + '原因', type: 'text', required: true }];
    if (lock) fields.push({ name: 'expiresAt', label: '锁到期时间（留空为永久）', type: 'datetime-local' });
    formModal(label + '备份集 · ' + r.backupSetCode, fields, v => {
      const body = { reason: v.reason };
      if (lock) body.expiresAt = v.expiresAt ? new Date(v.expiresAt).toISOString() : null;
      return change(view, id, act, body, '备份集已' + label);
    }, label);
  };
}

ACTIONS['backups:copy-path'] = () => copyPath($('#view')?.version?.repositoryPath);
ACTIONS['backups:copy-source-path'] = () => copyPath($('#view')?.version?.sourceRoot);

// 用途草稿仅留在本次登录的内存中。同一次提交重试保留幂等键。
const drafts = new WeakMap();
ACTIONS['backups:restore'] = id => {
  const view = $('#view'), r = selectedVersion(view, id);
  if (!can('backups.download') || r?.id !== id || r.status !== 'available') return;
  if (!drafts.has(App.user)) drafts.set(App.user, new Map());
  const cache = drafts.get(App.user);
  const draft = cache.get(id) || { purpose: '' };
  const ov = formModal('创建恢复请求 · ' + r.backupSetCode, [
    { name: 'version', type: 'static', html: `<strong>${esc(r.taskName)} · ${unit(r)}</strong>
      <p>业务时间 ${date(r.backupBusinessTime)}　整套 ${bytes(r.totalBytes)}</p>
      <p>${activeCheck(r) ? '该版本正在复查，建议等待结果。' : ''}${r.sizeSuspicious ? '大小可疑，请先核对文件。' : ''}提交后先进行下载前校验，目标机恢复需另行验证。</p>` },
    { name: 'purpose', label: '恢复用途', type: 'textarea', required: true, value: draft.purpose, placeholder: '说明恢复原因，将记入审计日志' }
  ], async v => {
    if (draft.pending) throw Error('该版本的请求仍在提交');
    if (!draft.key || draft.sent !== v.purpose) {
      draft.key = crypto.randomUUID?.() || Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join('');
      draft.sent = v.purpose;
    }
    draft.pending = true;
    try {
      const d = await api('/api/v1/admin/restore-requests', { method: 'POST',
        headers: { 'Idempotency-Key': draft.key }, body: { backupSetId: id, purpose: v.purpose, selection: { type: 'full' } } });
      if (!d?.restoreRequestId) throw Error('未收到请求编号，请到恢复列表核对');
      cache.delete(id);
      if (ov.isConnected && isCurrent(view)) location.hash = '#/restores/' + d.restoreRequestId;
    } finally { draft.pending = false; }
  }, '创建请求');
  cache.set(id, draft);
  const input = ov.querySelector('textarea');
  input.maxLength = 1000;
  input.setAttribute('aria-label', '恢复用途');
  input.oninput = () => { draft.purpose = input.value; cache.set(id, draft); };
};

function fileEvidence(d) {
  const files = Array.isArray(d.files) ? d.files : [];
  const failed = files.filter(f => f.verificationStatus === 'failed').length;
  const passed = files.filter(f => f.verificationStatus === 'verified').length;
  const complete = files.length && files.length === d.totalFiles && passed + failed === files.length;
  const result = failed ? badge('err', failed + ' 个失败') : complete ? badge('ok', '逐文件记录全部通过') : badge('mut', '结果未知');
  return `<section class="duty-block">
    <header><h2>文件清单</h2>${result}<small>${files.length} 条记录 · 仅反映文件校验，目标机恢复需单独验证。</small></header>
    ${tableHtml([
      { l: '相对路径', render: r => `<span class="mono">${esc(r.relativePath || '未知')}</span>` },
      { l: '大小', num: true, render: r => bytes(r.sizeBytes) },
      { l: '修改时间', render: r => date(r.lastModifiedAt) },
      { l: 'SHA-256', render: r => `<span class="mono">${esc(r.sha256 || '未知')}</span>` },
      { l: '文件校验记录', render: r => r.verificationStatus === 'verified' ? badge('ok', '通过')
          : r.verificationStatus === 'failed' ? badge('err', '失败') : badge('mut', '未知') }
    ], files, { empty: '<p class="duty-empty">无文件记录，校验结果未知</p>' })}</section>`;
}

function detailHtml(d) {
  const path = (value, act) => value
    ? `<span class="mono">${esc(value)}</span> <button class="small" data-ui-action="act" data-view="backups" data-action="${act}">复制路径</button>` : '未知';
  const locks = d.retentionLocks || [];
  return `<section class="duty-head">
      <div class="duty-title"><h1>${code(d)}</h1>${currentState(d)}${d.locked ? badge('wait', '已锁定') : ''}</div>
      ${actions(d, true)}
      <p><strong>${esc(d.taskName)} · ${unit(d)}</strong>　${esc(d.clientHostname)} · ${esc(d.applicationName)}　业务时间 ${date(d.backupBusinessTime)}</p>
    </section>
    <div class="archive-grid">
      <section class="duty-block"><header><h2>版本与校验</h2></header>
        <dl class="archive-facts">
          ${field('当前判断', (d.status === 'available' ? can('backups.download') ? '可申请恢复 · ' : '无申请权限 · ' : '') + advice(d, true))}
          ${activeCheck(d) ? field('复查开始', date(d.verifyingSince)) : ''}
          ${field('历史校验时间', date(d.verifiedAt) + (d.verifiedAt ? ' · 结果见文件记录' : ' · 无时间记录'))}
          ${field('上传时间', date(d.uploadedAt))}
          ${field('规模', bytes(d.totalBytes) + (count(d.totalFiles) ? ' · ' + d.totalFiles + ' 个文件' : ' · 文件数未知'))}
          ${field('保留至', date(d.retentionUntil))}
        </dl>
        ${d.sizeSuspicious ? `<p class="archive-risk">大小可疑 · ${esc(d.sizeSuspicionReason || '请与源数据核对文件规模。')}</p>` : ''}
      </section>
      <section class="duty-block"><header><h2>存放位置与清单</h2></header>
        <dl class="archive-facts">
          ${field('仓库路径', path(d.repositoryPath, 'copy-path'))}
          ${field('源数据路径', path(d.sourceRoot, 'copy-source-path'))}
          ${field('清单 SHA-256', `<span class="mono">${esc(d.manifestSha256 || '未知')}</span>`)}
        </dl>
      </section>
    </div>
    ${fileEvidence(d)}
    ${locks.length ? `<section class="duty-block"><header><h2>保留锁</h2></header>${tableHtml([
      { l: '原因', k: 'reason' }, { l: '锁定人', k: 'lockedByName' }, { l: '锁定时间', render: r => date(r.lockedAt) },
      { l: '到期', render: r => r.expiresAt ? date(r.expiresAt) : '永久' }, { l: '有效', render: r => r.active ? '是' : '否' }
    ], locks)}</section>` : ''}`;
}

// 只取同一 backupSetId 的最近三条，独立失败不影响文件清单和管理操作。
async function recentRequests(view, root, id, current) {
  let html;
  try {
    const q = new URLSearchParams({ page: 1, pageSize: 3, backupSetId: id });
    const data = checkPage(await read('restore-requests?' + q));
    if (data.items.some(r => r.backupSetId !== id)) throw Error();
    html = tableHtml([
      { l: '申请时间', render: r => date(r.requestedAt) },
      { l: '申请人', k: 'requestedByName' },
      { l: '当前阶段', render: stage },
      { l: '查看', render: r => `<a href="#/restores/${esc(r.id)}">恢复请求详情 →</a>` }
    ], data.items, { empty: '<p>此版本暂无恢复请求</p>' });
  } catch (e) { html = unavailable('关联请求', e); }
  if (!current()) return;
  repaint(view, () => {
    root.innerHTML = `<header><h2>本版本的恢复请求</h2><small>最多显示最近 3 条 · 交付后仍须在目标机验证</small></header>${html}`;
    root.removeAttribute('aria-busy');
  });
}

export async function vBackupDetail(id) {
  if (location.hash !== '#/backups/' + id) return;
  const context = App.state.backupContext;
  if (App.state.versionPage?.id !== id) App.state.versionPage = { id };
  const back = context?.id === id && can('backups.download') ? `<a href="#/restores/${esc(context.request)}">返回恢复请求</a>` : '';
  const view = mountDuty('backups', '备份集详情', `<div class="duty-tools archive-nav">
    <a href="#/backups">← 返回备份集列表</a>${back}<div class="spacer"></div>
    <span data-read></span><button data-refresh>刷新</button></div><div id="version">${loading()}</div><section class="duty-block" id="archive-recent" hidden></section>`, App.state.versionPage);
  const root = $('#version'), recent = $('#archive-recent');
  return attachRefresh(view, async current => {
    try {
      const d = await read('backups/' + encodeURIComponent(id));
      if (!current()) return;
      if (d?.id !== id) throw Error();
      view.version = d;
      const related = can('backups.download');
      repaint(view, () => { root.innerHTML = detailHtml(d); }, !related);
      markRead(view);
      if (related) {
        recent.hidden = false;
        recent.setAttribute('aria-busy', 'true');
        if (!recent.childNodes.length) recent.innerHTML = loading();
        await recentRequests(view, recent, id, current);
      }
    } catch (e) {
      if (!current()) return;
      view.version = null;
      recent.hidden = true;
      recent.removeAttribute('aria-busy');
      recent.replaceChildren();
      repaint(view, () => { root.innerHTML = unavailable('备份集详情', e, view.lastRead); });
    }
  });
}
