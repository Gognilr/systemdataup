import { api } from '../api.js';
import { App, LOADERS } from '../state.js';
import { $, esc, emptyState, fmtBytes, fmtDT, fmtRate, fmtDuration, status, tableHtml, clientName, xferBar, ipCell, osCell, lastSeenCell } from '../ui.js';
import { shell, loading, schedulePoll } from '../app.js';

/* 概览是「值守」组的落地页，上面还挂着「正在传输」，此前却一个定时器都没有——
   打开那一刻的快照会一直挂到手动刷新，而界面上没有任何地方说明数据截止到什么时候。
   一个挂在墙上显示器的概览页，和一个刚打开的，长得一模一样（实施方案 W5）。

   20 秒：概览上唯一会快速变的是「正在传输」，而真要盯传输的人会去传输页；
   20 秒足够让待办数、在线数、最近入库时间保持有意义。 */
const POLL_MS = 20000;

const byValue = (items, value) => (items || []).find(item => item.value === value)?.count || 0;

const DAY_STATUS = {
  success: { label: '成功', code: '✓', className: 'success' },
  failed: { label: '失败', code: '!', className: 'failed' },
  in_progress: { label: '进行中', code: '…', className: 'in-progress' },
  // 那天备出来过、那份备份后来被人删了。刻意用灰色而不是红色：
  // 它不是故障，用红色会让人去查一件根本没发生的事。
  deleted: { label: '备份已删除', code: '×', className: 'deleted' },
  no_schedule: { label: '当日无计划', code: '—', className: 'no-schedule' }
};

function dateLabel(value) {
  const date = new Date(value);
  return `${date.getMonth() + 1}/${date.getDate()}`;
}

function dayStatus(value) {
  return DAY_STATUS[value] || DAY_STATUS.no_schedule;
}

/* ── 待办队列 ──
   判定规则只在服务端一份（ReportService.GetTodoSummaryAsync），与待办页读同一个端点。
   此前这里不调它，而是拿四个 summary 端点在浏览器里重算，于是和待办页有四处对不上：
   自动登记的客户端完全不统计、问题任务按热力图里有没有 failed 日算、
   严重告警把已确认的也算进来、恢复请求受 pageSize=100 封顶。
   局域网自动登记形态下第一条必然触发——客户端不需要审批，四项全 0，
   概览显示「一切正常」而待办页明明列着事项。 */
// href 指向「能把这件事做完的地方」：审批可以在待办页就地完成，
// 自动登记更是只有待办聚合算得出来（「最近 7 天 lan_simple 登记」没有对应的列表页筛选）；
// 其余三类要么只能过去看（任务），要么在专页上还有后续动作可做，仍指向原来的列表页。
const TODO_SECTIONS = [
  { key: 'pendingApprovalClients', title: '客户端等待审批', detail: '审批后才会签发客户端证书', href: '#/todo', name: c => c.hostname },
  { key: 'recentAutoEnrollments', title: '最近自动登记的客户端', detail: '7 天内自动上线，确认是不是预期内的机器', href: '#/todo', name: c => c.hostname },
  { key: 'problematicTasks', title: '备份任务预检异常', detail: '任务最近一次扫描发现问题', href: '#/tasks', name: t => t.name },
  { key: 'missedBackups', title: '备份未按计划完成', detail: '已超过备份计划及配置的宽限期', href: '#/alerts', name: a => a.taskName || a.title },
  { key: 'readyRestores', title: '恢复请求等待签发', detail: '恢复请求已就绪，等待管理员确认', href: '#/restores', name: r => r.backupSetCode },
  { key: 'criticalAlerts', title: '严重告警未确认', detail: '严重告警需要先确认，再进入处理流程', href: '#/alerts', name: a => a.title }
];

const todoTotal = summary => TODO_SECTIONS.reduce((n, section) => n + (summary?.[section.key]?.count || 0), 0);

function renderTodoQueue(summary) {
  const rows = TODO_SECTIONS
    .map(section => ({ section, count: summary?.[section.key]?.count || 0, items: summary?.[section.key]?.items || [] }))
    .filter(row => row.count);

  if (!rows.length) {
    return emptyState('ok', { title: '没有待处理事项', sub: '仅统计待办队列内的六类事项' });
  }
  // 服务端一次把 count 和前几条明细都给了，顺手把头两条的名字带出来：
  // 光一个数字看不出「是哪台机器」，还得点进去才知道该不该管。
  return rows.map(({ section, count, items }) => {
    const names = items.slice(0, 2).map(section.name).filter(Boolean).join('、');
    return `<a class="dashboard-todo-item" href="${esc(section.href)}">
    <span class="todo-count">${esc(count)}</span>
    <span class="todo-copy"><strong>${esc(section.title)}</strong><small>${esc(names ? `${names}${count > 2 ? ' 等' : ''}` : section.detail)}</small></span>
    <span aria-hidden="true">→</span>
  </a>`;
  }).join('');
}

function renderMatrix(summary) {
  const dates = summary.dates || [];
  const rows = summary.matrix || [];
  if (!dates.length || !rows.length) {
    return emptyState('first', { title: '还没有可展示的备份任务', sub: '创建并启用任务后，这里会显示最近 14 天的执行状态' });
  }

  const head = dates.map(date => `<th class="day-head" scope="col"><time datetime="${esc(date)}">${dateLabel(date)}</time></th>`).join('');
  const heatRows = rows.map(row => `<tr>
    <td class="task-name"><a href="#/tasks/${esc(row.taskId)}">${esc(row.taskName)}</a><span class="sub">${esc(row.clientHostname || '')}</span></td>
    ${(row.days || []).map(day => {
      const info = dayStatus(day.status);
      const label = `${dateLabel(day.date)} ${info.label}，${esc(day.backupSetCount || 0)} 个备份集`;
      return `<td class="matrix-cell ${info.className}" title="${esc(label)}" aria-label="${esc(label)}"><span class="cell-code">${info.code}</span><span class="sr-only">${esc(info.label)}</span></td>`;
    }).join('')}
  </tr>`).join('');

  const accessibleRows = rows.map(row => `<tr>
    <th scope="row"><a href="#/tasks/${esc(row.taskId)}">${esc(row.taskName)}</a></th>
    ${(row.days || []).map(day => `<td>${esc(dayStatus(day.status).label)}${day.backupSetCount ? `（${esc(day.backupSetCount)} 个）` : ''}</td>`).join('')}
  </tr>`).join('');

  return `<div class="matrix-scroll" role="region" aria-label="最近 14 天备份任务状态矩阵" tabindex="0">
    <table class="matrix-table"><caption class="sr-only">任务 × 日期备份执行状态，符号和文字同时表达状态</caption><thead><tr><th class="task-head" scope="col">任务 / 客户端</th>${head}</tr></thead><tbody>${heatRows}</tbody></table>
  </div>
  <div class="matrix-legend" aria-label="状态图例">
    <span class="success"><i aria-hidden="true"></i>成功</span><span class="failed"><i aria-hidden="true"></i>失败</span><span class="in-progress"><i aria-hidden="true"></i>进行中</span><span class="deleted"><i aria-hidden="true"></i>备份已删除</span><span class="no-schedule"><i aria-hidden="true"></i>当日无计划</span>
  </div>
  <details class="matrix-a11y"><summary>以文字表格查看（无障碍替代）</summary>
    <div class="matrix-scroll"><table><caption class="sr-only">任务 × 日期状态文字表格</caption><thead><tr><th scope="col">任务</th>${head}</tr></thead><tbody>${accessibleRows}</tbody></table></div>
  </details>`;
}

function renderTrend(dailyUploads) {
  const data = dailyUploads || [];
  if (!data.length) return '<div class="empty">最近 14 天没有入库记录</div>';
  const max = Math.max(1, ...data.map(item => Number(item.count) || 0));
  const points = data.map((item, index) => {
    const x = data.length === 1 ? 50 : (index / (data.length - 1)) * 100;
    const y = 64 - ((Number(item.count) || 0) / max) * 56;
    return `${x},${y}`;
  }).join(' ');
  return `<svg class="trend-svg" viewBox="0 0 100 70" preserveAspectRatio="none" role="img" aria-label="最近 14 天入库量趋势"><line x1="0" y1="64" x2="100" y2="64"></line><polyline points="${points}"></polyline></svg>
    <div class="matrix-legend"><span>最近 ${esc(data.length)} 天</span><span>最高 ${esc(max)} 个备份集 / 日</span></div>`;
}

// 二进制单位与卷的字节数一致，避免把 1000 GiB 写成 1000 GB。
function volumeBytes(bytes) {
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
  let index = 0;
  while (bytes >= 1024 && index < units.length - 1) { bytes /= 1024; index++; }
  return `${Number(bytes.toFixed(2))} ${units[index]}`;
}

function volumeUsage(capacity) {
  const { diskTotalBytes: total, diskFreeBytes: free } = capacity ?? {};
  if (!validCount(total) || !total || !validCount(free) || free > total) return null;
  const used = total - free;
  const percent = used / total * 100;
  // 仍有余量不能四舍五入到“已满”，极小占用也不能报成空盘。
  const label = free && percent >= 99.95 ? '<100%' : used && percent < 0.05 ? '<0.1%'
    : `${Number(percent.toFixed(1))}%`;
  return { total, free, used, percent, label, critical: free / total <= 0.05 };
}

function renderCapacity(cap, fetchedAt) {
  const volume = volumeUsage(cap);
  const repository = validCount(cap?.repositoryBytes) ? volumeBytes(cap.repositoryBytes) : '未知';
  const measured = Date.parse(cap?.measuredAt);
  const time = Number.isFinite(measured) ? `采集于 ${timeHtml(measured)}` : `获取于 ${timeHtml(fetchedAt)}`;
  let usage = '<div class="notice warning">磁盘容量未知，请检查仓库目录、挂载和访问权限。</div>';
  if (volume) {
    const { free, used, total, percent, label, critical } = volume;
    const summary = `已用 ${volumeBytes(used)} / ${volumeBytes(total)}`;
    const remaining = `剩余 ${volumeBytes(free)}`;
    usage = `<div class="capacity-stat"><strong>${esc(label)}</strong><span>${summary}</span></div>
      <div class="capacity-meter" role="meter" aria-label="当前仓库卷已用比例" aria-valuemin="0" aria-valuemax="100"
        aria-valuenow="${percent}" aria-valuetext="${esc(label)}，${summary}，${remaining}">
        <span style="width:${percent}%"></span></div>
      <div class="capacity-free">${remaining}${critical ? '，请尽快扩容或调整存储位置' : ''}</div>`;
  }
  return `<div class="capacity-card${volume?.critical ? ' is-critical' : ''}">
    <div class="dashboard-section-head"><h2>当前仓库卷</h2><small>服务账户可见空间</small></div>
    ${usage}
    <div class="capacity-logical">全部可用备份逻辑总量　${repository}</div>
    <div class="text-muted">含不同存储位置的版本，按文件大小合计。${volume ? time : ''}</div>
  </div>`;
}

/* ── 在线客户端资源 ──
   "现在哪台机器吃紧"是运维每天都要回答的问题，此前只能一台台点进详情去看。
   排序不按名字：有告警的、内存最紧张的排最前，否则真正要看的那台会淹没在列表中间。 */
function renderClientResources(rows) {
  if (!rows || !rows.length)
    return emptyState('first', { title: '还没有客户端上报指标', sub: '客户端完成审批并开始心跳后，这里会显示实时资源占用' });

  const pct = v => (v == null ? '—' : `${Number(v).toFixed(0)}%`);
  // 阈值与服务端告警默认值对齐（CPU 85 / 内存 90 / 源盘可用 10），
  // 免得界面标红的和真正触发告警的不是同一批机器。
  const warn = (v, limit) => (v != null && Number(v) >= limit ? ' class="cell-warn"' : '');

  return tableHtml(
    [
      { l: '客户端', render: r => `<a href="#/clients/${esc(r.id)}"><b>${esc(clientName(r))}</b></a><span class="sub mono">${esc(r.hostname)}</span>` },
      // 看出「哪台吃紧」之后，下一步就是照着 IP 连过去看一眼。
      // 复用客户端列表页那个单元格：同一台机器在两页上必须显示同一个地址，
      // 连 title 里"这是对端地址还是自报网卡地址"的说明也一并沿用。
      { l: 'IP', render: r => ipCell(r) },
      { l: '状态', render: r => status('client_status', r.status) },
      { l: '系统', render: r => osCell(r) },
      { l: 'CPU', render: r => `<span${warn(r.cpuPercent, 85)}>${pct(r.cpuPercent)}</span>` },
      { l: '内存', render: r => `<span${warn(r.memoryPercent, 90)}>${pct(r.memoryPercent)}</span>`
          + (r.memoryTotalBytes ? `<span class="sub">${fmtBytes(r.memoryTotalBytes - (r.memoryAvailableBytes || 0))} / ${fmtBytes(r.memoryTotalBytes)}</span>` : '') },
      { l: 'Agent 内存', render: r => (r.agentMemoryBytes ? fmtBytes(r.agentMemoryBytes) : '—') },
      { l: '源盘可用', render: r => r.minSourceDiskFreePercent == null
          ? '<span class="sub">无源盘</span>'
          : `<span${r.minSourceDiskFreePercent <= 10 ? ' class="cell-warn"' : ''}>${pct(r.minSourceDiskFreePercent)}</span><span class="sub mono">${esc(r.minSourceDiskName || '')}</span>` },
      { l: '告警', render: r => (r.activeAlertCount ? `<a href="#/alerts" class="cell-warn">${esc(r.activeAlertCount)}</a>` : '—') },
      // 与客户端列表同一口径：看的是最近一次**通信**而不只是心跳。
      // 同一台机器在两个页面上显示两个不同的「最后一次有动静」，比不显示更糟。
      { l: '最近通信', render: r => lastSeenCell(r) }
    ],
    rows);
}

/* ── 正在传输 ──
   备份在跑的时候，概览页是人第一眼看的地方。此前这里没有任何一个数字会动，
   一份几十 GB 的备份传两小时，概览上和什么都没发生完全一样。
   只放摘要和最该盯的三条，完整列表在「传输中」页。 */
function renderTransfers(rows) {
  if (!rows || !rows.length) return '';
  const total = rows.reduce((n, r) => n + Number(r.totalBytes || 0), 0);
  const done = rows.reduce((n, r) => n + Number(r.uploadedBytes || 0), 0);
  const rated = rows.filter(r => r.bytesPerSecond != null);
  const rate = rated.reduce((n, r) => n + Number(r.bytesPerSecond), 0);
  const stalled = rows.filter(r => r.stalled).length;
  // 服务端已按「卡住的优先、剩余量大的优先」排好，直接取前三条即可。
  const top = rows.slice(0, 3);
  return `<section class="card"><div class="dashboard-section-head">
      <h2>正在传输</h2><a href="#/transfers">查看全部 →</a>
    </div>
    <div class="text-muted">${esc(rows.length)} 条 · ${fmtBytes(done)} / ${fmtBytes(total)} · 合计 ${rated.length ? fmtRate(rate) : '速度计算中'}${stalled ? ` · <span class="cell-warn">${esc(stalled)} 条疑似卡住</span>` : ''}</div>
    ${tableHtml([
      { l: '客户端', render: r => `<a href="#/clients/${esc(r.clientId)}">${esc(r.clientDisplayName || r.hostname)}</a>` },
      { l: '任务', k: 'taskName' },
      { l: '进度', render: r => `${xferBar(r.percent, r.stalled)}<span class="sub">${Number(r.percent).toFixed(1)}% · ${fmtBytes(r.uploadedBytes)} / ${fmtBytes(r.totalBytes)}</span>` },
      { l: '速度', num: true, render: r => fmtRate(r.bytesPerSecond) },
      { l: '预计剩余', num: true, render: r => (r.etaSeconds == null ? '<span class="sub">—</span>' : esc(fmtDuration(r.etaSeconds))) }
    ], top)}</section>`;
}

function notificationBannerHtml(s) {
  if (!s || s.configured) return '';
  return `<div class="notice warning">未配置通知渠道，值班期间请主动查看告警。
    <a href="#/notifications">去配置通知渠道 →</a></div>`;
}

function configBackupHtml(s) {
  if (!s) return '';
  const what = s.latestExportedAt
    ? (s.ageDays === 0 ? '24 小时内导出过' : `${s.ageDays} 天前`)
    : '从未导出过';
  if (!s.overdue) {
    return `<div class="notice text-muted">最近配置包：${esc(what)} · <a href="#/settings">配置备份</a></div>`;
  }
  return `<div class="notice warning">最近配置包：<strong>${esc(what)}</strong>${s.latestExportedAt ? `，超过 ${esc(s.overdueDays)} 天阈值` : ''}。
    请核实配置包与仓库文件是否均有异机副本。
    <a href="#/settings">现在去导出一份 →</a></div>`;
}

// 每个来源独立保留最后一次成功响应。缓存仅属于当前视图，切页或重新登录不复用。
const validCount = n => Number.isSafeInteger(n) && n >= 0;
const rows = v => Array.isArray(v) && v.every(row => row && typeof row === 'object');
const sources = [
  ['clients', '客户端统计', 'reports/client-summary', v => validCount(v.totalClients) && rows(v.byStatus)
    && v.byStatus.every(row => validCount(row.count) && typeof row.value === 'string')],
  ['backups', '入库趋势', 'reports/backup-summary', v => rows(v.dailyUploads)],
  ['tasks', '任务与容量', 'reports/task-summary', v => validCount(v.totalTasks) && Array.isArray(v.dates)
    && rows(v.matrix) && v.matrix.every(row => rows(row.days))],
  ['todo', '待办队列', 'reports/todo-summary', v => TODO_SECTIONS.every(({ key }) =>
    validCount(v[key]?.count) && rows(v[key].items))],
  ['resources', '客户端资源', 'clients/resource-overview?limit=50', rows],
  ['transfers', '正在传输', 'upload-sessions/active', rows],
  ['config', '配置备份', 'config-backup/status', v => typeof v.overdue === 'boolean'
    && (v.latestExportedAt ? validCount(v.ageDays) : v.overdue)],
  ['notify', '通知渠道', 'notification-settings/status', v => typeof v.configured === 'boolean']
];

async function readSource([key, , path, valid], previous) {
  try {
    const data = await api('/api/v1/admin/' + path, { signal: AbortSignal.timeout(15000) });
    if (data == null || !valid(data)) throw new Error('invalid response');
    return { data, at: Date.now() };
  } catch (error) {
    // 撤权后不能再展示缓存的明细。只有部署明确返回的 NOT_SUPPORTED 才属于不适用。
    if (error.status === 403 || error.status === 401) return { issue: '无权限' };
    if (key === 'config' && error.status === 400 && error.code === 'NOT_SUPPORTED')
      return { unsupported: true };
    return { ...previous, unsupported: false, issue: '暂不可用' };
  }
}

function timeHtml(at) {
  return `<time datetime="${new Date(at).toISOString()}">${fmtDT(at)}</time>`;
}

function sourceLabel(key, source) {
  if (source.unsupported) return '当前部署不适用';
  if (source.issue) return source.issue + (source.at && key === 'notify' ? (source.data.configured ? '，上次已配置' : '，上次未配置') : '');
  const d = source.data;
  switch (key) {
    case 'clients': return `${d.totalClients} 台`;
    case 'tasks': return `${d.totalTasks} 个任务`;
    case 'todo': return `${todoTotal(d)} 项`;
    case 'resources': return d.length ? `${d.length} 台已上报` : '无上报记录';
    case 'transfers': return `${d.length} 条`;
    case 'config': return !d.latestExportedAt ? '从未导出' : d.overdue ? '已超期' : '未超期';
    case 'notify': return d.configured ? '已配置' : '未配置';
    default: return '已更新';
  }
}

function sourcePanel(state, missing, expanded) {
  const lines = sources.map(([key, name]) => {
    const s = state[key];
    const time = s.at ? `最近成功 ${timeHtml(s.at)}` : '';
    return `<li data-source="${key}"${s.issue ? ' class="source-issue"' : ''}>
      <span>${name} · ${esc(sourceLabel(key, s))}</span><span>${time}</span></li>`;
  });
  return `<details class="dashboard-sources"${expanded || missing.length ? ' open' : ''}>
    <summary>查看各来源状态和最近成功时间</summary><ul>${lines.join('')}</ul></details>
    ${missing.length ? `<div class="notice warning">
      <strong>数据未更新</strong>　${missing.map(([key, name]) => name + '（' + state[key].issue + '）').join('、')}
      <button class="small" data-retry-sources>重试未更新来源</button></div>` : ''}`;
}

function showData(source, render) {
  if (source.unsupported) return '<div class="text-muted">配置备份 · 当前部署不适用</div>';
  if (!source.data) return `<div class="notice warning">${source.issue}，无法确认当前数据</div>`;
  if (!source.issue) return render(source.data);
  if (Array.isArray(source.data) && !source.data.length)
    return `<div class="notice warning">${source.issue}，暂无可核实的记录</div>`;
  return `<div class="notice warning">仅供参考，以下为 ${timeHtml(source.at)} 的历史数据</div>${render(source.data)}`;
}

function renderOverview(view, state) {
  const { clients, backups, tasks, todo, resources, transfers, config, notify } = state;
  const missing = sources.filter(([key]) => state[key].issue);
  const todoCount = todo.issue ? null : todoTotal(todo.data);
  const empty = !clients.issue && !tasks.issue && !clients.data.totalClients && !tasks.data.totalTasks;
  const offline = clients.issue ? 0 : byValue(clients.data.byStatus, 'offline') + byValue(clients.data.byStatus, 'suspected_offline');
  const warnings = [];
  if (!tasks.issue) {
    const volume = volumeUsage(tasks.data.capacity);
    if (!volume) warnings.push('磁盘容量未知');
    else if (volume.critical) warnings.push(`仓库卷空间紧张，剩余 ${volumeBytes(volume.free)}`);
  }
  if (missing.length) warnings.push(`${missing.length} 个来源未核实`);
  if (offline) warnings.push(`${offline} 台离线或疑似离线`);
  if (!notify.issue && !notify.data.configured) warnings.push('通知渠道未配置');
  if (!config.issue && config.data?.overdue)
    warnings.push(config.data.latestExportedAt ? '配置备份已超期' : '配置备份从未导出');
  if (!transfers.issue && transfers.data.some(row => row.stalled)) warnings.push('传输疑似卡住');
  const title = todoCount === null ? '待办未核实' : todoCount ? `${todoCount} 项需要关注`
    : empty ? '尚无监控对象' : '暂无已知待办';
  const details = [];
  if (clients.data) details.push(`${clients.issue ? '上次记录 ' : ''}${byValue(clients.data.byStatus, 'online')} 台在线`);
  if (tasks.data) {
    const prefix = tasks.issue ? '上次记录 ' : '';
    details.push(prefix + tasks.data.totalTasks + ' 个备份任务');
    details.push(prefix + (tasks.data.lastSuccessfulUploadAt
      ? '最近可用备份入库 ' + fmtDT(tasks.data.lastSuccessfulUploadAt) : '暂无可用备份记录'));
  }
  const expanded = view.querySelector('.dashboard-sources')?.open;
  const warning = warnings.length || todoCount;
  view.innerHTML = `<div class="dashboard-statusbar overview-summary${warning ? ' has-work' : ''}">
    <div role="status"><strong class="status-title">${title}</strong>
      ${warnings.length ? `<span class="status-warning">${warnings.join(' · ')}</span>` : ''}</div>
    <div class="status-meta">${details.map(d => `<span>${esc(d)}</span>`).join('')}
      <span>待办上次更新 ${todo.at ? timeHtml(todo.at) : '尚无记录'}</span></div>
    </div>
    ${sourcePanel(state, missing, expanded)}
    ${notify.issue ? '' : notificationBannerHtml(notify.data)}
    ${config.issue ? '' : showData(config, configBackupHtml)}
    ${transfers.data?.length ? showData(transfers, renderTransfers) : ''}
    <div class="dashboard-columns">
      <section class="card"><div class="dashboard-section-head"><h2>待办队列</h2><a href="#/todo">查看全部 →</a></div>
        <div class="dashboard-todo">${todo.issue && !todoTotal(todo.data) ? '<div class="notice warning">待办未核实，请重试</div>' : showData(todo, renderTodoQueue)}</div></section>
      <section class="card">${showData(tasks, data => renderCapacity(data.capacity, tasks.at))}
        <div class="dashboard-section-head"><h2>入库趋势</h2><small>最近 14 天</small></div>
        ${showData(backups, data => renderTrend(data.dailyUploads))}</section>
    </div>
    <section class="card"><div class="dashboard-section-head"><h2>客户端资源</h2><small>最近一次通信 · 告警与内存吃紧的排前</small></div>
      ${showData(resources, renderClientResources)}</section>
    <section class="card"><div class="dashboard-section-head"><h2>备份时序</h2><small>最近 14 天 · 任务按异常优先</small></div>
      ${showData(tasks, renderMatrix)}</section>`;
}

LOADERS.overview = () => $('#view')?.refreshOverview?.();

export async function vDashboard() {
  $('#app').innerHTML = shell('overview', '概览', loading());
  const view = $('#view');
  let state = {};
  let inFlight = false;
  const active = () => view.isConnected && location.hash.replace(/^#\/?/, '').split('/')[0] === 'overview';

  async function update(retryOnly = false) {
    if (!active() || inFlight) return;
    inFlight = true;
    const retry = view.querySelector('[data-retry-sources]');
    if (retry) retry.disabled = true;
    try {
      const selected = sources.filter(([key]) => !retryOnly || state[key]?.issue);
      const updates = await Promise.all(selected.map(async spec =>
        [spec[0], await readSource(spec, state[spec[0]])]));
      if (!active()) return;
      state = { ...state, ...Object.fromEntries(updates) };
      renderOverview(view, state);
    } finally {
      inFlight = false;
      if (active()) schedulePoll('overview', LOADERS.overview, POLL_MS);
    }
  }

  view.refreshOverview = () => update();
  view.addEventListener('click', event => {
    if (event.target.closest('[data-retry-sources]')) update(true);
  });
  clearInterval(App.freshnessTimer);
  App.freshnessTimer = setInterval(() => {
    if (!active()) { clearInterval(App.freshnessTimer); App.freshnessTimer = null; return; }
    let expired = false;
    for (const s of Object.values(state)) {
      if (!s.issue && s.at && Date.now() - s.at > POLL_MS * 3) {
        s.issue = '数据过期';
        expired = true;
      }
    }
    if (expired) renderOverview(view, state);
  }, 1000);
  await update();
}
