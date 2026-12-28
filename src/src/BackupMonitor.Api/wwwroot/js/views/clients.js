/* js/views/clients.js —— 客户端列表 / 详情 / 审批类动作 */
import { api } from '../api.js';
import { App, ACTIONS, LOADERS } from '../state.js';
import {
  $, esc, L, optsOf, status, fmtBytes, fmtDT, absTime, shortId,
  tableHtml, pagerHtml, skeleton, batchBarHtml, toast, errToast, confirmModal,
  formModal, openModal, closeModal, clientName, clientCaps, actBtn, actMenu, ipCell, laterOf, osCell, versionCore
} from '../ui.js';
import { loading } from '../app.js';
import { can, isCurrent, mountDuty, pollDuty, repaint, position, failure } from '../duty.js';
import { activity, renderClientRuntimeDetail } from './client-runtime.js';

const read = path => api('/api/v1/admin/' + path, { signal: AbortSignal.timeout(15000) });

export async function vClients() {
  if (location.hash !== '#/clients') return;
  const st = App.state.clients ??= { page: 1, pageSize: 20, status: '', keyword: '', totalCount: 0,
    selected: [], rows: [], includeRevoked: false, sortKey: 'createdAt', sortDesc: true };
  App.batchActs.clients = clientBatchActions.filter(a => can(a.bulk ? 'operations.batch' : 'clients.manage'));
  const view = mountDuty('clients', '客户端管理', `
    <section class="duty-head">
      <div class="duty-title" id="client-summary-chips"><h1>客户端</h1></div>
      <div class="duty-tools">
        <a class="button" href="/downloads/BackupMonitor.Agent.Setup.exe" download>下载安装程序</a>
        <button id="client-advanced-toggle" aria-expanded="false" aria-controls="client-advanced">安装与部署</button>
        <button data-refresh>刷新</button>
      </div>
      <div id="client-advanced" hidden>${deploymentHtml()}</div>
    </section>
    <form class="duty-tools" id="clientFilters">
      <div id="client-scope">${scopeTabsHtml(st)}</div>
      <select id="f_status" aria-label="客户端状态"><option value="">全部状态</option>
        ${optsOf(L.client_status).map(o => `<option value="${o.v}">${o.t}</option>`).join('')}</select>
      <input id="f_kw" type="search" aria-label="主机名或显示名称" placeholder="主机名或显示名称" value="${esc(st.keyword)}">
      <button class="primary" type="submit">查询</button>
      <button type="reset">清空</button>
      <span>最后通信取请求和心跳中较晚的时间。点击客户端查看资源采样。</span>
    </form>
    <div id="bb-clients"></div>
    <div id="vwrap">${loading()}</div>`);
  if (!view) return;
  view.dataset.preserveActionFocus = '';
  // 选中范围仅限眼前这一页。勾选、计数和批量目标必须在同一次事件中同步。
  view.addEventListener('change', e => {
    if (!e.target.matches('[data-sel],[data-selall]')) return;
    e.stopPropagation();
    const all = view.querySelector('[data-selall]');
    const items = [...view.querySelectorAll('[data-sel]')];
    if (e.target === all) items.forEach(el => { el.checked = all.checked; });
    st.selected = items.filter(el => el.checked).map(el => el.dataset.sel);
    all.checked = st.selected.length === items.length;
    all.indeterminate = !!st.selected.length && !all.checked;
    $('#bb-clients').innerHTML = batchBarHtml('clients');
  });
  const filters = $('#clientFilters'), statusSelect = $('#f_status'), keyword = $('#f_kw');
  statusSelect.value = st.status;
  $('#client-advanced-toggle').onclick = e => {
    const panel = $('#client-advanced');
    panel.hidden = !panel.hidden;
    e.currentTarget.setAttribute('aria-expanded', String(!panel.hidden));
    if (!panel.hidden && can('system.manage')) loadDeploymentStatus();
  };
  if (can('system.manage')) loadDeploymentStatus();
  function apply(status, includeRevoked = st.includeRevoked) {
    st.status = statusSelect.value = status;
    st.includeRevoked = status === 'revoked' || includeRevoked;
    st.page = 1;
    st.keyword = keyword.value = keyword.value.trim();
    repaint(view, () => { $('#client-scope').innerHTML = scopeTabsHtml(st); }, false);
    view.refresh();
  }
  filters.onsubmit = e => { e.preventDefault(); apply(statusSelect.value); };
  filters.onreset = e => { e.preventDefault(); keyword.value = ''; apply('', false); };
  statusSelect.onchange = () => apply(statusSelect.value);
  $('#client-scope').onclick = e => {
    const scope = e.target.closest('[data-arg]')?.dataset.arg;
    if (scope) apply(scope === 'revoked' ? 'revoked' : st.status === 'revoked' ? '' : st.status, scope !== 'active');
  };
  $('#client-summary-chips').onclick = e => {
    const value = e.target.closest('[data-filter-value]')?.dataset.filterValue;
    if (value) apply(st.status === value ? '' : value);
  };
  view.addEventListener('toggle', e => {
    const menu = e.target;
    if (!menu.matches('.act-menu[open]')) return;
    const anchor = menu.getBoundingClientRect();
    const bounds = view.getBoundingClientRect();
    const height = menu.querySelector('.act-menu-pop').offsetHeight + 8;
    menu.toggleAttribute('data-above', bounds.bottom - anchor.bottom < height && anchor.top - bounds.top >= height);
  }, true);
  view.addEventListener('keydown', e => {
    const menu = e.target.closest('.act-menu[open]');
    if (e.key === 'Escape' && menu) {
      e.stopPropagation();
      menu.open = false;
      menu.querySelector('summary').focus();
    }
  });
  LOADERS.clients = () => view.refresh();
  await pollDuty(view, () => st.rows.some(r => r.runtimeState && r.runtimeState !== 'idle') ? 8000 : 60000,
    current => Promise.all([loadSummary(view, st, current), loadClients(view, st, current)]));
}

async function loadSummary(view, st, current) {
  const root = view.querySelector('#client-summary-chips');
  try {
    const d = await read('reports/client-summary');
    if (!current()) return;
    if (!Number.isInteger(d?.totalClients) || d.totalClients < 0 || !Array.isArray(d.byStatus) ||
        d.byStatus.some(x => !x?.value || !Number.isInteger(x.count) || x.count < 0) ||
        d.byStatus.reduce((n, x) => n + x.count, 0) !== d.totalClients) throw Error();
    const chips = d.byStatus.map(x => `<button class="filter-chip" data-focus="chip-${esc(x.value)}"
      data-filter-value="${esc(x.value)}" aria-pressed="${st.status === x.value}">${esc(L.client_status[x.value] || x.value)} <strong>${x.count}</strong></button>`).join('');
    repaint(view, () => { root.innerHTML = `<h1>全部客户端 ${d.totalClients}</h1>${chips}`; }, false);
  } catch (e) {
    if (current()) repaint(view, () => { root.innerHTML = `<h1>客户端</h1><span class="cell-warn">全局统计${failure(e)}</span>`; }, false);
  }
}

function deploymentHtml() {
  return `<div id="deployment-status-card" class="card" role="status">${can('system.manage') ? '正在读取部署状态…' : '无权限查看部署状态'}</div>
    <div class="card onboarding-card">
      <div class="dashboard-section-head"><h2>新电脑安装</h2><small>确认登记模式与窗口后再安装</small></div>
      <ol class="onboarding-steps">
        <li><strong>下载</strong><span>将安装程序复制到目标电脑。</span></li>
        <li><strong>运行</strong><span>双击 BackupMonitor.Agent.Setup.exe，检查发现的服务器地址。</span></li>
        <li><strong>安装</strong><span>按部署模式完成登记，回到列表核对审批和通信状态。</span></li>
      </ol>
      <p>Windows Server 2016 及以上可直接安装。2012 / 2012 R2 请先安装 KB2999226 和 VC++ 2015-2022 运行库。可先在目标机运行 check-prereq.cmd 自检。</p>
    </div>
    <div class="card">
      <h2>高级部署</h2>
      <p>Secure 模式需要注册令牌。ZIP 包内的 install-agent.ps1 需要 PowerShell 3.0 以上。</p>
      <div class="toolbar compact-toolbar">
        <a class="button" href="#/registration-tokens">管理注册令牌</a>
        <a class="button" href="/downloads/BackupMonitor.Agent.zip" download>下载兼容 ZIP 包</a>
        <a class="button" href="/downloads/VC_redist.x64.exe" download>下载 VC++ 2015-2022 运行库</a>
        <a class="button" href="/downloads/check-prereq.cmd" download>下载安装前自检脚本</a>
      </div>
    </div>`;
}

/* 「落后」有两种，处置完全不同，所以要说清是哪一种。

   Agent 落后 → 下发一次升级就完事。
   Agent 已经最新、只有升级执行器落后 → 那是另一回事：它住在安装目录之外，
   升级换不到它自己，只能等自更新机制把它换过去（1.3.2 起），换不过去要人工上机器。
   两种都写成「低于随附 X」，看的人会按第一种去处理，然后发现下发了也没用。 */
function outdatedReason(versionStatus, clientId, agentVersion, bundledVersion) {
  const item = (versionStatus?.outdatedClients || []).find(c => c.clientId === clientId);
  // 一律比「核心」版本号：随附版本带 40 位提交号，客户端自报的不带，
  // 拿原串比会把两个 1.3.2 判成不相等，于是每一台都显示成 Agent 落后。
  const bundled = versionCore(bundledVersion);
  const agentCurrent = bundled && versionCore(agentVersion) === bundled;
  return agentCurrent && item?.updaterVersion
    ? `升级执行器 ${versionCore(item.updaterVersion)} 低于随附 ${bundled}`
    : `低于随附 ${bundled}`;
}

function scopeOf(st) {
  if (st.status === 'revoked') return 'revoked';
  return st.includeRevoked ? 'all' : 'active';
}

function scopeTabsHtml(st) {
  const cur = scopeOf(st);
  const tabs = [['active', '未注销'], ['revoked', '已注销'], ['all', '全部']];
  return `<div class="segmented" role="group" aria-label="客户端范围">${tabs.map(([v, t]) =>
    `<button class="seg${cur === v ? ' active' : ''}" type="button" data-focus="scope-${v}" data-arg="${v}"${cur === v ? ' aria-current="true"' : ''}>${esc(t)}</button>`
  ).join('')}</div>`;
}

async function loadDeploymentStatus() {
  const wrap = $('#deployment-status-card');
  if (!wrap) return;
  try {
    const d = await read('deployment-status');
    const dbOk = d.databaseStatus === 'healthy';
    const autoText = d.automaticEnrollment ? '局域网自动登记已启用' : 'Secure 模式：需要注册令牌';

    // 窗口本身一直是生效的，但界面此前把两件事混成了一句话：按钮写「开放登记 30 分钟」，
    // 旁边显示的却是安装默认的 24 小时窗口——两个数字对不上，管理员自然怀疑它没生效。
    // 现在分开说：当前窗口什么时候关（以及这个时间是哪来的），和「再开 N 分钟」这个动作。
    const minutes = d.enrollmentExtendMinutes || 30;
    const windowText = !d.enrollmentOpenUntilUtc
      ? '<span class="status status--off pill">未开放</span>'
      : (d.enrollmentWindowOpen
        ? `<span class="status status--ok pill">开放中</span> 到期 ${fmtDT(d.enrollmentOpenUntilUtc)}${d.enrollmentWindowIsInstallDefault ? '（安装默认窗口，没人开过）' : ''}`
        : `<span class="status status--off pill">已关闭</span> 于 ${fmtDT(d.enrollmentOpenUntilUtc)} 到期`);
    const openButton = d.automaticEnrollment
      ? `<div class="enroll-window">
           <div><span class="text-muted">免令牌登记窗口：</span>${windowText}</div>
           ${can('clients.manage') ? `<button class="button" id="open-enrollment-window">再开放 ${esc(minutes)} 分钟</button>` : ''}
           <div class="hint">这个窗口只管一件很窄的事：<b>新机器不带令牌</b>的局域网登记。
             已注册的客户端走 mTLS 证书，带令牌注册的机器走令牌校验，两者都不受它影响——
             窗口关着不会让任何已有客户端断掉。</div>
         </div>`
      : '';
    wrap.innerHTML = `<div class="dashboard-section-head"><h2>部署状态</h2><small>${d.checkedAtUtc ? fmtDT(d.checkedAtUtc) : ''}</small></div>
      <div class="deployment-status-grid">
        <div><span>服务器地址</span><strong class="mono">${esc(d.serverAddress)}</strong></div>
        <div><span>服务状态</span><strong>${d.serverStatus === 'running' ? '运行中' : esc(d.serverStatus || '未知')}</strong></div>
        <div><span>数据库状态</span><strong class="status status--${dbOk ? 'ok' : 'err pill'}">${dbOk ? '正常' : esc(d.databaseStatus || '未知')}</strong></div>
        <div><span>客户端安装包</span><strong>${esc(d.clientInstallerVersion || '未知')}</strong></div>
      </div>
      <p class="text-muted deployment-mode">${esc(autoText)} · 部署模式：${esc(d.deploymentMode || 'Secure')}</p>
      ${openButton}`;
    const openWindowButton = $('#open-enrollment-window');
    if (openWindowButton) openWindowButton.addEventListener('click', App.openEnrollmentWindow);
  } catch (e) {
    wrap.innerHTML = `<div class="dashboard-section-head"><h2>部署状态</h2><small class="status status--err pill">读取失败</small></div><p class="text-muted">${esc(e.message)}</p>`;
  }
}

App.openEnrollmentWindow = async function () {
  try {
    const result = await api('/api/v1/admin/deployment-status/enrollment-window', { method: 'POST' });
    toast(`免令牌登记窗口已开放至 ${fmtDT(result.enrollmentOpenUntilUtc)}（只影响新机器）`, 'ok');
    await loadDeploymentStatus();
  } catch (e) {
    toast(e.message || '无法开放自动登记窗口', 'err');
  }
};

function rowActions(r) {
  const caps = clientCaps(r);
  const button = (action, label, opts = {}) => actBtn({ view: 'clients', action, label, id: r.id, ...opts });
  if (caps.canApprove) return can('clients.manage')
    ? `${button('approve', '审批', { cls: 'primary' })} ${button('reject', '拒绝', { cls: 'danger' })}` : '—';
  const probe = can('tasks.manage') ? button('probe', '探测备份目录', {
    allowed: caps.canDispatch, why: caps.whyDispatch, small: false
  }) : '';
  if (!can('clients.manage')) return probe;
  const primary = button('metrics', '刷新指标', { allowed: caps.canDispatch, why: caps.whyDispatch, hint: caps.whyDispatch });
  const more = actMenu([
    button('edit', '重命名 / 改分组', { small: false }),
    probe,
    caps.canEnable
      ? button('enable', '启用', { cls: 'primary', small: false })
      : button('disable', '禁用', { allowed: caps.canDisable, why: caps.whyDisable, small: false }),
    r.maintenanceUntil ? button('maintenance-end', '结束维护', { small: false }) : button('maintenance', '进入维护模式', { small: false }),
    button('revoke', '注销', { cls: 'danger', allowed: caps.canRevoke, why: caps.whyRevoke, small: false }),
    r.status === 'revoked' ? button('delete', '删除记录', { cls: 'danger', small: false }) : ''
  ]);
  return `${primary} ${more}`;
}

function clientTable(st, versions) {
  const outdated = new Set(versions?.outdatedClients?.map(c => c.clientId));
  const filtered = st.keyword || st.status;
  const cols = [
    { l: '客户端 / 主机名', k: 'hostname', sort: true, render: r =>
      `<a href="#/clients/${esc(r.id)}"><b>${esc(clientName(r))}</b></a>${maintenanceBadge(r)}<span class="sub mono">${esc(r.hostname)}</span>` },
    { l: '状态', k: 'status', sort: true, render: r =>
      `${status('client_status', r.status)}<span class="sub">${activity(r)}</span>` },
    { l: '最后通信', render: r => absTime(laterOf(r.lastSeenAt, r.lastHeartbeatAt)) },
    { l: '最近心跳', k: 'lastHeartbeatAt', sort: true, render: r => absTime(r.lastHeartbeatAt) },
    { l: 'IP / 分组', render: r => `${ipCell(r)}<span class="sub">${esc(r.clientGroupName || '未分组')}</span>` },
    { l: 'Agent / 系统', k: 'agentVersion', sort: true, render: r =>
      `${esc(r.agentVersion || '未知')}${outdated.has(r.id) ? `<span class="cell-warn"> · ${esc(outdatedReason(versions, r.id, r.agentVersion, versions.bundledVersion))}</span>` : ''}
       <span class="sub">${osCell(r)}</span>` },
    { l: '证书剩余', num: true, render: r => r.certificateRemainingDays == null ? '—' : `${esc(r.certificateRemainingDays)} 天` },
    { l: '告警 / 任务', num: true, render: r =>
      `${r.activeAlertCount > 0 ? `<span class="status status--err pill">${esc(r.activeAlertCount)}</span>` : esc(r.activeAlertCount ?? '—')} / ${esc(r.taskCount ?? '—')}` }
  ];
  if (can('clients.manage') || can('tasks.manage')) cols.push({ l: '操作', num: true, render: rowActions });
  return tableHtml(cols, st.rows, { stateKey: 'clients', rowKey: r => r.id,
    empty: `<div class="duty-empty">${filtered ? '没有匹配当前筛选条件的客户端' : '当前范围内没有客户端，可在上方查看安装与部署说明。'}</div>` });
}

function prepareTable(wrap, st) {
  if (!App.batchActs.clients.length) wrap.querySelectorAll('.tsel').forEach(el => el.remove());
  for (const sort of wrap.querySelectorAll('[data-sort-column]')) {
    const button = document.createElement('button');
    button.dataset.focus = 'sort-' + sort.dataset.sortColumn;
    Object.assign(button.dataset, sort.dataset);
    button.append(...sort.childNodes);
    sort.replaceWith(button);
  }
  for (const tr of wrap.querySelectorAll('tr[data-row-key]')) {
    const menu = tr.querySelector('.act-menu summary');
    if (menu) menu.dataset.focus = 'more-' + tr.dataset.rowKey;
    tr.querySelector('[data-sel]')?.setAttribute('aria-label', '选择 ' + tr.querySelector('a').textContent);
  }
  const all = wrap.querySelector('[data-selall]');
  if (all) all.indeterminate = !!st.selected.length && !all.checked;
}

async function loadClients(view, st, current) {
  const wrap = view.querySelector('#vwrap');
  const q = new URLSearchParams({ page: st.page, pageSize: st.pageSize,
    sortBy: st.sortKey, sortDescending: st.sortDesc });
  if (st.status) q.set('status', st.status);
  if (st.includeRevoked) q.set('includeRevoked', 'true');
  if (st.keyword) q.set('keyword', st.keyword);
  const changed = view.query && view.query !== String(q);
  if (changed) {
    st.selected = [];
    $('#bb-clients').replaceChildren();
    if (wrap.contains(document.activeElement)) view.returnTo = { ...position(view), top: 0 };
    wrap.inert = true;
  }
  view.query = String(q);
  try {
    const [data, versions] = await Promise.all([
      read('clients?' + q),
      read('clients/agent-version-status').catch(() => null)
    ]);
    if (!current() || location.hash !== '#/clients') return;
    if (!Number.isInteger(data?.totalCount) || data.totalCount < 0 || !Array.isArray(data.items) ||
        data.items.length > data.totalCount || data.items.some(r => !r?.id || !r.status)) throw Error();
    const last = Math.max(1, Math.ceil(data.totalCount / st.pageSize));
    if (st.page > last) {
      st.page = last;
      return loadClients(view, st, current);
    }
    if (data.totalCount && !data.items.length) throw Error();
    st.totalCount = data.totalCount;
    st.rows = data.items;
    st.selected = st.selected.filter(id => st.rows.some(r => r.id === id));
    const scope = { active: '未注销', revoked: '已注销', all: '全部' }[scopeOf(st)];
    const label = [scope, st.status !== 'revoked' && L.client_status[st.status], st.keyword && `“${st.keyword}”`].filter(Boolean).join(' · ');
    const drift = Array.isArray(versions?.outdatedClients) ? versions : null;
    const menu = wrap.querySelector('.act-menu[open]');
    const opened = menu?.closest('tr').dataset.rowKey;
    wrap.inert = false;
    if (changed) view.scrollTop = 0;
    repaint(view, () => {
      wrap.innerHTML = `<div class="duty-results" data-results tabindex="-1"><strong>${esc(label)}</strong>
        <span>列表获取于 ${fmtDT(new Date())}</span>${drift ? '' : '<span class="cell-warn">版本比对不可用</span>'}
        ${pagerHtml('clients', st)}</div><div class="monitor-table">${clientTable(st, drift)}</div>`;
      prepareTable(wrap, st);
      if (opened && !changed) {
        const next = wrap.querySelector(`[data-row-key="${CSS.escape(opened)}"] .act-menu`);
        if (next) {
          next.toggleAttribute('data-above', menu.hasAttribute('data-above'));
          next.open = true;
        }
      }
      $('#bb-clients').innerHTML = batchBarHtml('clients');
    });
  } catch (e) {
    if (!current()) return;
    st.rows = [];
    st.selected = [];
    wrap.inert = false;
    repaint(view, () => {
      $('#bb-clients').replaceChildren();
      wrap.innerHTML = `<div class="duty-empty" data-results tabindex="-1" role="alert">客户端列表${failure(e)}，请刷新重试</div>`;
    });
  }
}

/* §5.2 批量动作：选中行后工具条变形出现（逐条调用既有端点，无需后端改动）*/
App.batchActs = App.batchActs || {};
/* 每一项都写清「什么样的机器轮得上」。判据与单行按钮共用 clientCaps——
   已注销的机器选中之后，这些按钮原先全是亮的，点下去服务端一律 409。 */
const clientBatchActions = [
  { t: '立即备份', primary: true, bulk: true,
    allow: r => clientCaps(r).canUpload, why: '所选机器都不能下发备份（离线、已禁用/已注销，或正忙）',
    fn: async ids => {
      const d = await api('/api/v1/admin/operations/precheck-batches', { method: 'POST', body: {
        scope: { clientIds: ids }, onlyEnabled: true
      } });
      toast(`已下发 ${d.dispatchedCommands} 条预检指令，另有 ${d.skippedTasks} 个跳过（未启用或客户端不可用）`, 'ok');
    } },
  // 这条走的是「我已经知道要传哪一份」的路子，日常不该用到——日常用上面的「立即备份」。
  { t: '按编号补传（高级）', bulk: true,
    allow: r => clientCaps(r).canUpload, why: '所选机器都不能接收上传指令',
    fn: ids => openClientUploadBatch(ids) },
  { t: '刷新指标',
    allow: r => clientCaps(r).canDispatch, why: '所选机器都连不上，指令下发了也没人执行',
    fn: id => api(`/api/v1/admin/clients/${id}/refresh-metrics`, { method: 'POST' }) },
  { t: '禁用',
    allow: r => clientCaps(r).canDisable, why: '所选机器都不能禁用（待审批、已禁用/已注销，或正忙）',
    fn: id => api(`/api/v1/admin/clients/${id}/disable`, { method: 'POST', body: { reason: '批量禁用' } }) },
  { t: '注销', danger: true,
    allow: r => clientCaps(r).canRevoke, why: '所选机器都不能注销（已注销、待审批，或正忙）',
    confirm: async () => await confirmModal('批量注销不可恢复，将吊销所选客户端的全部证书，确定继续？'),
    fn: id => api(`/api/v1/admin/clients/${id}/revoke`, { method: 'POST', body: { reason: '批量注销' } }) },
  { t: '删除记录', danger: true,
    allow: r => r.status === 'revoked', why: '只有已注销的机器才能删除记录',
    confirm: async ids => await confirmModal(`删除这 ${ids.length} 台已注销机器的记录？记录删掉之后在列表里就找不到它们了；名下还有备份任务的会被跳过。`),
    fn: id => api(`/api/v1/admin/clients/${id}`, { method: 'DELETE' }) }
];

/*
  * 批量上传接口接收候选备份集 ID，而客户端列表没有候选集查询端点。因此动作仍从选中的客户端上下文发起，但让操作员粘贴预检产生的候选 ID；不伪造客户端到候选集的映射，也不改后端契约。
 */
function openClientUploadBatch(clientIds) {
  return new Promise(resolve => {
    const ov = openModal('按编号补传', `
      <p class="text-muted">日常备份请用「立即备份」，不需要用到这里。这一项是给「已经检查过、但当时没传成功，现在想指定几份补传」的情况用的。</p>
      <p class="text-muted">已选中 ${clientIds.length} 台客户端。编号可以在「运行记录」页里打开这个批次的「批次详情」，在「这次备份」一列找到，一行一个。</p>
      <div class="frow"><label>备份编号 *</label><textarea id="cb_candidate_ids" class="mono" placeholder="一行一个，形如 3f2a1c9e-…"></textarea></div>
      <div class="form-grid"><div class="frow"><label>批次名称</label><input id="cb_name" placeholder="可选"></div><div class="frow"><label>同时传几台</label><input id="cb_cc" type="number" min="1" max="50" value="2"><div class="hint">其余的排队等着，前一台传完才放下一台</div></div></div>
      <div class="frow inline"><label><input type="checkbox" id="cb_skip_busy" checked> 跳过有活动上传的客户端</label></div>`, { okText: '创建批量上传' });
    let settled = false;
    const finish = value => { if (settled) return; settled = true; closeModal(); resolve(value); };
    ov.querySelector('[data-close]').addEventListener('click', () => finish(false), { once: true });
    ov.addEventListener('click', ev => { if (ev.target === ov) finish(false); }, { once: true });
    ov.querySelector('[data-ok]').addEventListener('click', async () => {
      const ids = $('#cb_candidate_ids').value.split(/\r?\n/).map(x => x.trim()).filter(Boolean);
      if (!ids.length) { toast('请至少填一个备份编号', 'err'); return; }
      const btn = ov.querySelector('[data-ok]'); btn.disabled = true;
      try {
        const d = await api('/api/v1/admin/operations/upload-batches', { method: 'POST', headers: { 'Idempotency-Key': crypto.randomUUID() }, body: {
          candidateBackupSetIds: ids, name: $('#cb_name').value.trim() || null,
          maxConcurrentClients: Number($('#cb_cc').value) || 2, skipBusyClients: $('#cb_skip_busy').checked
        } });
        toast(`批量上传已创建（${d.totalItems} 项）`, 'ok');
        finish(true);
      } catch (e) { errToast(e); btn.disabled = false; }
    });
  });
}

/* 删除一条已注销的记录。服务端只接受已注销的，并且名下还有备份任务时会拒绝——
   那句拒绝原样弹给人看，它比这里能写的任何提示都准确。 */
/* 维护中的标记。

   必须显眼：不标的话，事后「为什么这台停了两天没人报警」会变成悬案。
   剩余时间也写出来——「维护中」三个字不告诉你它还要静默多久。 */
function maintenanceBadge(r) {
  if (!r.maintenanceUntil) return '';
  const left = new Date(r.maintenanceUntil) - Date.now();
  if (left <= 0) return '';
  const h = Math.floor(left / 3600000);
  const m = Math.floor((left % 3600000) / 60000);
  const text = h > 0 ? `还剩 ${h} 小时 ${m} 分` : `还剩 ${m} 分`;
  return ` <span class="status status--mut pill" title="${esc(r.maintenanceReason || '')}">维护中 · ${esc(text)}</span>`;
}

ACTIONS['clients:maintenance'] = async id => {
  formModal('进入维护模式', [
    { name: 'hours', label: '维护多久', type: 'select', value: '4',
      options: [
        { v: '1', t: '1 小时' }, { v: '2', t: '2 小时' }, { v: '4', t: '4 小时' },
        { v: '8', t: '8 小时' }, { v: '24', t: '24 小时' }, { v: '72', t: '3 天' }
      ],
      hint: '到点自动恢复，不需要你记得关。提前做完可以随时点「结束维护」。' },
    { name: 'reason', label: '维护原因', type: 'text', required: true }
  ], async vals => {
    await api(`/api/v1/admin/clients/${id}/maintenance`, { method: 'POST', body: {
      hours: Number(vals.hours), reason: vals.reason
    } });
    toast('已进入维护模式，期间告警照常产生，暂停发送通知', 'ok');
    await LOADERS.clients();
  }, '进入维护');
};

ACTIONS['clients:maintenance-end'] = async id => {
  await api(`/api/v1/admin/clients/${id}/maintenance`, { method: 'DELETE' });
  toast('维护模式已结束，通知恢复', 'ok');
  await LOADERS.clients();
};

ACTIONS['clients:delete'] = async id => {
  if (!await confirmModal('删除这台已注销机器的记录？删掉之后它不再出现在列表里。它的备份集不受影响，但如果名下还有备份任务，需要先在「备份任务」页删除那些任务。')) return;
  try {
    await api(`/api/v1/admin/clients/${id}`, { method: 'DELETE' });
    toast('记录已删除', 'ok');
    LOADERS.clients();
  } catch (e) { errToast(e); }
};

ACTIONS['clients:approve'] = async id => {
  if (!await confirmModal('审批通过该客户端并为其签发 mTLS 证书？')) return;
  const d = await api(`/api/v1/admin/clients/${id}/approve`, { method: 'POST' });
  toast(`已审批，证书指纹 ${d.certificateThumbprint}，有效期至 ${fmtDT(d.certificateExpiresAt)}`, 'ok');
  LOADERS.clients();
};
/* 「我看过了，这台机器是预期内的」。只把条目从待办队列摘掉——客户端本来就在正常工作，
   状态、证书一概不动，所以不弹确认框：这个动作没有需要人再想一遍的后果，
   而误点的代价只是少看一眼，条目还能在客户端列表里找回来。 */
ACTIONS['clients:confirm-enrollment'] = async id => {
  await api(`/api/v1/admin/clients/${id}/confirm-enrollment`, { method: 'POST' });
  toast('已确认，这台机器不再出现在待办里', 'ok');
  LOADERS.clients();
};
ACTIONS['clients:reject'] = async id => {
  formModal('拒绝注册', [{ name: 'reason', label: '拒绝原因', type: 'text', placeholder: '可选' }], async v => {
    await api(`/api/v1/admin/clients/${id}/reject`, { method: 'POST', body: { reason: v.reason || null } });
    toast('已拒绝该注册请求', 'ok'); LOADERS.clients();
  }, '拒绝');
};
/* 重命名 / 改分组。名字和分组是纯服务端属性——心跳只回写时间偏移、对端 IP、网卡列表和状态，
   从不碰这两项，所以改完不会被下一次心跳冲掉，重装（supersede 重新登记）也会继承过去。
   当前值现取详情而不是拿列表行里的：这个动作一天用不了几次，多一次请求换"改的是最新值"。 */
ACTIONS['clients:edit'] = async id => {
  const view = $('#view');
  const [d, groups] = await Promise.all([
    read(`clients/${id}`),
    read('clients/groups').catch(() => null)
  ]);
  if (!isCurrent(view)) return;
  const editable = Array.isArray(groups) && (!d.clientGroupId || groups.some(g => g.id === d.clientGroupId));
  const options = [{ v: '', t: '不分组' }].concat((groups || []).map(g => ({ v: g.id, t: g.name })));
  formModal(`重命名 / 改分组：${clientName(d)}`, [
    { name: 'displayName', label: '显示名称', type: 'text', required: true, value: d.displayName,
      hint: `只改界面上的称呼，主机名（${d.hostname}）不变；客户端重启、重装后这个名字都保留` },
    editable ? { name: 'clientGroupId', label: '分组', type: 'select', value: d.clientGroupId || '', options,
      hint: options.length > 1 ? '' : '还没有建过任何客户端分组，暂时只能选「不分组」' }
      : { name: 'groupNotice', type: 'static', html: '分组信息不可用，保存名称会保留原分组。' }
  ], async v => {
    await api(`/api/v1/admin/clients/${id}`, { method: 'PATCH', body: {
      displayName: v.displayName,
      ...(editable ? { clientGroupId: v.clientGroupId || null } : {})
    } });
    toast('已保存', 'ok'); LOADERS.clients();
  }, '保存');
};
ACTIONS['clients:disable'] = async id => {
  formModal('禁用客户端', [{ name: 'reason', label: '禁用原因', type: 'text', placeholder: '可选' }], async v => {
    await api(`/api/v1/admin/clients/${id}/disable`, { method: 'POST', body: { reason: v.reason || null } });
    toast('客户端已禁用', 'ok'); LOADERS.clients();
  }, '禁用');
};
ACTIONS['clients:enable'] = async id => {
  formModal('启用客户端', [{ name: 'reason', label: '启用原因', type: 'text', placeholder: '可选',
    hint: '会写进客户端备注，方便以后回溯这台机器为什么停过又开了' }], async v => {
    await api(`/api/v1/admin/clients/${id}/enable`, { method: 'POST', body: { reason: v.reason || null } });
    toast('客户端已启用，等下一次心跳就会回到在线', 'ok'); LOADERS.clients();
  }, '启用');
};
ACTIONS['clients:revoke'] = async id => {
  formModal('注销客户端', [{ name: 'reason', label: '注销原因', type: 'text', required: true, hint: '将吊销全部证书，不可恢复' }], async v => {
    if (!await confirmModal('注销不可恢复，确定继续？')) throw new Error('已取消');
    await api(`/api/v1/admin/clients/${id}/revoke`, { method: 'POST', body: { reason: v.reason } });
    toast('客户端已注销', 'ok'); LOADERS.clients();
  }, '注销');
};
/* 主动探测这台机器上像备份目录的地方（B7）。
   结果里真正有价值的是**未监控的那几行**——已经被任务盯着的那些只是让人确认没漏。 */
ACTIONS['clients:probe'] = async id => {
  const dispatched = await api(`/api/v1/admin/clients/${id}/probe-backup-dirs`, {
    method: 'POST', body: { maxDepth: 4, maxCandidates: 20 }
  });
  const ov = openModal('探测备份目录', '<div class="hint">正在让客户端扫描各个磁盘…（最多半分钟）</div>', { persistent: true });
  const body = html => { if (document.body.contains(ov)) ov.querySelector('.mbody').innerHTML = html; };

  const deadline = Date.now() + 90000;
  while (Date.now() < deadline) {
    if (!document.body.contains(ov)) return;
    await new Promise(r => setTimeout(r, 1500));
    if (!document.body.contains(ov)) return;

    let r;
    try { r = await api(`/api/v1/admin/clients/probe-backup-dirs/${dispatched.commandId}`); }
    catch (e) { body(`<div class="empty">${esc(e.message)}</div>`); return; }

    if (r.status === 'succeeded') { body(probeResultHtml(r)); return; }
    if (r.status === 'failed' || r.status === 'expired' || r.status === 'cancelled') {
      body(`<div class="empty">${esc(r.resultMessage || '探测失败：' + r.status)}</div>`);
      return;
    }
    body(`<div class="hint">客户端正在扫描…（当前状态：${esc(r.status)}）</div>`);
  }
  body('<div class="hint">客户端一直没有回应。它可能离线了，稍后再试。</div>');
};

function probeResultHtml(response) {
  const found = (response.result && response.result.candidates) || [];
  const coverage = new Map((response.coverage || []).map(c => [c.path, c]));
  const notes = [];
  if (response.result && response.result.truncated)
    notes.push('磁盘太大，没有扫完（有时间上限）。下面是已经找到的那些。');
  const denied = (response.result && response.result.deniedPaths) || [];
  if (denied.length)
    notes.push(`有 ${denied.length} 个目录没有读取权限，没能看进去——那里也可能有备份。`);

  if (!found.length) {
    return `<div class="hint">没有找到像备份目录的地方。这不代表这台机器上没有备份，
      只代表自动判断没认出来——到「备份任务 → 新建」里自己指一个目录更可靠。</div>
      ${notes.map(n => `<div class="hint">${esc(n)}</div>`).join('')}`;
  }

  const unmonitored = found.filter(c => !(coverage.get(c.path) || {}).monitored).length;
  return `<p><strong>找到 ${found.length} 个像备份目录的地方，其中 ${unmonitored} 个还没被监控。</strong></p>
    ${notes.map(n => `<div class="hint">${esc(n)}</div>`).join('')}
    ${found.map(c => {
      const cov = coverage.get(c.path);
      const monitored = cov && cov.monitored;
      return `<div class="probe-row${monitored ? ' is-monitored' : ''}">
        <div class="probe-main">
          <div class="probe-path">${esc(c.path)}</div>
          <ul class="probe-signals">${(c.signals || []).map(x => `<li>${esc(x)}</li>`).join('')}</ul>
          <div class="sub">${esc(c.fileCount)} 个文件 · ${fmtBytes(c.totalBytes)}${
            c.newestFileAt ? ' · 最新 ' + esc(fmtDT(c.newestFileAt)) : ''}</div>
        </div>
        <span class="sub">${monitored ? '已被任务「' + esc(cov.taskName || '') + '」监控' : '未监控'}</span>
      </div>`;
    }).join('')}
    <div class="hint">要把未监控的目录接进来，到「备份任务 → 新建任务」，向导第一屏也有同一个探测入口，
      在那里可以直接点「用这个目录建任务」。</div>`;
}

ACTIONS['clients:metrics'] = async id => {
  const d = await api(`/api/v1/admin/clients/${id}/refresh-metrics`, { method: 'POST' });
  toast(`指令 ${shortId(d.commandId)} 已下发，请等待下次心跳上报指标`, 'ok');
};

export async function vClientDetail(id) {
  const route = '#/clients/' + id;
  if (location.hash !== route) return;
  // 服务配置变更后复用已挂载的详情，保留滚动位置与焦点。
  const existing = $('#view');
  if (existing?.dataset.clientId === id && isCurrent(existing)) return existing.refresh();
  const fromTransfers = App.state.transfers?.destination === route;
  if (fromTransfers) App.state.transfers.destination = null;
  const back = fromTransfers ? '<a href="#/transfers">← 返回传输</a>' : '<a href="#/clients">← 返回客户端列表</a>';
  // 详情和列表共用路由前缀，但返回位置分别保存。
  const detailState = App.state.clientDetail?.id === id ? App.state.clientDetail : (App.state.clientDetail = { id });
  const view = mountDuty('clients', '客户端详情', `<div>
    <div class="runtime-head">${back}<div class="duty-tools"><span id="clientTime"></span>
      <button data-refresh>刷新页面</button></div></div><div id="clientDetail" tabindex="-1" data-results>${loading()}</div>
    </div>`, detailState);
  if (!view) return;
  view.dataset.clientId = id;
  view.dataset.preserveActionFocus = '';
  const wrap = view.querySelector('#clientDetail');
  const time = view.querySelector('#clientTime');
  await pollDuty(view, () => view.busy ? 10000 : 60000, async current => {
    try {
      const [detail, history] = await Promise.all([
        read(`clients/${id}`),
        read(`clients/${id}/metrics?hours=24&limit=1440`).catch(e => ({ error: failure(e) }))
      ]);
      if (!current() || location.hash !== route) return;
      if (!detail?.id || detail.id !== id || !detail.status) throw Error();
      view.busy = detail.runtimeState && detail.runtimeState !== 'idle';
      const open = wrap.querySelector('.runtime-technical')?.open;
      const html = renderClientRuntimeDetail(detail, history?.clientId === id ? history : { error: history?.error });
      time.textContent = '详情获取于 ' + fmtDT(new Date());
      repaint(view, () => {
        wrap.parentElement.classList.add('runtime-shell');
        wrap.innerHTML = html;
        if (open) wrap.querySelector('.runtime-technical').open = true;
      });
    } catch (e) {
      if (!current() || location.hash !== route) return;
      time.textContent = '';
      repaint(view, () => {
        wrap.innerHTML = `<div class="duty-empty" role="alert">客户端详情${failure(e)}，请刷新重试</div>`;
      });
    }
  });
}

/* ── 关键 Windows 服务监控 ──
   这块配置此前完全没有入口：表在、Agent 会探测、界面有展示，就是没人能往里写。
   空状态那句「在客户端配置中添加需要监控的 Windows 服务」指向的是一个不存在的地方。

   加入口时顺带把「怎么填服务名」这件事解决掉——理由和目录浏览一样：
   要填的是 SCM 服务名而不是显示名，SQL Server 默认实例叫 MSSQLSERVER、
   命名实例叫 MSSQL$SQLEXPRESS，代理服务又是另外两个名字。敲错一个字符的后果
   是监控了一个不存在的服务，而它的表现是状态永远「服务不存在」——
   看起来像服务挂了，实际是名字写错了，几乎没人能靠自查发现。 */

const SERVICE_DISCOVER_TIMEOUT_MS = 90000;

ACTIONS['clients:addService'] = async clientId => {
  const picked = await pickInstalledService(clientId);
  if (!picked) return;
  await openServiceForm(clientId, null, picked);
};

ACTIONS['clients:editService'] = async compound => {
  const [clientId, definitionId] = String(compound).split(':');
  const list = await api(`/api/v1/admin/clients/${clientId}/monitored-services`);
  const current = (list || []).find(x => x.definitionId === definitionId);
  if (!current) { toast('该监控项已不存在', 'err'); return vClientDetail(clientId); }
  await openServiceForm(clientId, current, null);
};

ACTIONS['clients:delService'] = async compound => {
  const [clientId, definitionId] = String(compound).split(':');
  if (!await confirmModal('不再监控这个服务？历史状态记录会保留，但从此不再检查也不再告警。')) return;
  await api(`/api/v1/admin/clients/${clientId}/monitored-services/${definitionId}`, { method: 'DELETE' });
  toast('已移出监控', 'ok');
  vClientDetail(clientId);
};

/* 从客户端真实安装的服务里挑一个。
   客户端离线或版本过旧时退回手工输入——不能因为拿不到列表就把功能整个堵死。 */
function pickInstalledService(clientId) {
  return new Promise(resolve => {
    let settled = false;
    const finish = v => { if (!settled) { settled = true; resolve(v); } };

    // persistent：这个弹窗要等客户端应答十几秒，误点一次遮罩就得从头再等一遍。
    const ov = openModal('添加关键服务 · 读取这台机器上的服务', skeleton(5), { wide: true, persistent: true });
    ov.addEventListener('bm:dismiss', () => finish(null));
    const alive = () => document.body.contains(ov);
    const body = html => { if (alive()) ov.querySelector('.mbody').innerHTML = html; };
    const footer = html => { if (alive()) ov.querySelector('.mfoot').innerHTML = `<button data-close>关闭</button>${html || ''}`; };

    let services = [];
    let keyword = '';

    ov.addEventListener('input', ev => {
      if (!ev.target.matches('[data-svc-filter]')) return;
      keyword = ev.target.value.trim().toLowerCase();
      renderList(true);
    });

    ov.addEventListener('click', ev => {
      const row = ev.target.closest('[data-svc-pick]');
      if (row) {
        const name = row.dataset.svcPick;
        const service = services.find(s => s.serviceName === name);
        finish({ serviceName: name, displayName: service ? service.displayName : name });
        closeModal();
        return;
      }
      if (ev.target.closest('[data-svc-manual]')) {
        finish({ serviceName: '', displayName: '' });
        closeModal();
      }
    });

    (async () => {
      try {
        const dispatched = await api(`/api/v1/admin/clients/${clientId}/monitored-services/discover`, { method: 'POST' });
        const deadline = Date.now() + SERVICE_DISCOVER_TIMEOUT_MS;
        while (Date.now() < deadline) {
          if (!alive()) return;
          await new Promise(r => setTimeout(r, 1500));
          if (!alive()) return;
          const result = await api(
            `/api/v1/admin/clients/${clientId}/monitored-services/discover/${dispatched.commandId}`);
          if (result.status === 'succeeded') {
            services = (result.result && result.result.services) || [];
            renderList(false);
            return;
          }
          if (['failed', 'cancelled', 'expired', 'rejected'].includes(result.status))
            throw new Error(result.resultMessage || `客户端未能返回服务列表（${result.status}）`);
          body(`<div class="hint">已下发指令，等待客户端执行…（${esc(result.status)}）</div>${skeleton(4)}`);
        }
        throw new Error('等待客户端响应超时。客户端可能离线，或 Agent 版本低于 1.1.0。');
      } catch (e) {
        if (!alive()) return;
        body(`<div class="empty">${esc(e.message)}</div>`);
        footer('<button class="primary" data-svc-manual>手工输入服务名</button>');
      }
    })();

    function renderList(keepFocus) {
      if (!alive()) return;
      const filtered = keyword
        ? services.filter(s =>
            s.serviceName.toLowerCase().includes(keyword) || (s.displayName || '').toLowerCase().includes(keyword))
        : services;

      const rows = filtered.slice(0, 300).map(s => `
        <div class="svcrow${s.alreadyMonitored ? ' is-monitored' : ''}"
             ${s.alreadyMonitored ? '' : `data-svc-pick="${esc(s.serviceName)}"`}>
          <div class="svcrow__main">
            <b>${esc(s.displayName)}</b>
            <span class="mono sub">${esc(s.serviceName)}</span>
          </div>
          <span class="dmeta">${esc(L.service_actual[s.status] || s.status)}${
            s.startType ? ' · ' + esc(L.service_start_type[s.startType] || s.startType) : ''}</span>
          ${s.alreadyMonitored ? '<span class="dmeta">已在监控</span>' : '<span class="dmeta">选择 ›</span>'}
        </div>`).join('');

      body(`<p class="hint" style="margin-top:0">这台机器上装了 ${services.length} 个服务，点一个把它加入监控。</p>
        <input data-svc-filter placeholder="按名字筛选，如 sql / 用友 / postgres" value="${esc(keyword)}">
        <div class="svclist">${rows || '<div class="empty">没有匹配的服务</div>'}</div>
        ${filtered.length > 300 ? `<div class="hint">匹配到 ${filtered.length} 个，仅显示前 300 个，请继续输入筛选</div>` : ''}`);
      footer('<button data-svc-manual>找不到？手工输入服务名</button>');

      if (keepFocus) {
        const input = ov.querySelector('[data-svc-filter]');
        if (input) { input.focus(); input.setSelectionRange(input.value.length, input.value.length); }
      }
    }
  });
}

async function openServiceForm(clientId, current, picked) {
  const isEdit = !!current;
  const fields = [];
  if (isEdit) {
    fields.push({
      name: 'serviceStatic', type: 'static', label: 'Windows 服务名',
      html: `<div class="dirpath">${esc(current.serviceName)}</div>`,
      hint: '服务名不能改——换一个名字等于换一个监控对象，请移除后重新添加'
    });
  } else {
    fields.push({
      name: 'serviceName', label: 'Windows 服务名', type: 'text', required: true,
      value: picked ? picked.serviceName : '',
      placeholder: 'MSSQLSERVER',
      hint: '服务控制管理器里的名称，不是显示名'
    });
  }

  fields.push(
    { name: 'displayName', label: '界面上的称呼', type: 'text',
      value: isEdit ? current.displayName : (picked ? picked.displayName : ''),
      placeholder: '留空则用服务名' },
    { name: 'expectedState', label: '期望状态', type: 'select',
      value: isEdit ? current.expectedState : 'running',
      options: optsOf(L.service_expected),
      hint: '实际状态与期望不符时才算异常' },
    { name: 'alertOnMismatch', label: '告警', labelText: '状态不符时产生告警',
      type: 'checkbox', value: isEdit ? current.alertOnMismatch : true },
    { name: 'enabled', label: '状态', labelText: '启用这条监控',
      type: 'checkbox', value: isEdit ? current.enabled : true, advanced: true }
  );

  formModal(isEdit ? `编辑监控：${current.displayName}` : '添加关键服务', fields, async vals => {
    const body = {
      displayName: vals.displayName || null,
      expectedState: vals.expectedState,
      alertOnMismatch: vals.alertOnMismatch,
      enabled: vals.enabled
    };
    if (isEdit) {
      await api(`/api/v1/admin/clients/${clientId}/monitored-services/${current.definitionId}`,
        { method: 'PUT', body });
    } else {
      body.serviceName = vals.serviceName;
      await api(`/api/v1/admin/clients/${clientId}/monitored-services`, { method: 'POST', body });
    }
    toast(isEdit ? '已保存' : '已加入监控', 'ok');
    vClientDetail(clientId);
  }, isEdit ? '保存' : '添加');
}
