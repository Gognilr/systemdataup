import { api } from '../api.js';
import { App, LOADERS } from '../state.js';
import { $, closeModal, esc, fmtBytes, fmtDT, fmtRate, fmtDuration, status, tableHtml, clientName, xferBar, ipCell, osCell, lastSeenCell } from '../ui.js';
import { shell, loading, schedulePoll } from '../app.js';

// 可见时每 20 秒轮询，超过三轮未成功获取的来源转为过期。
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
  return Object.hasOwn(DAY_STATUS, value) ? DAY_STATUS[value] : { label: '状态未知', code: '?', className: 'unknown' };
}

// 只按六组服务端 count 汇总。items 是截断的预览，首屏优先展示可定位的故障。
const TODO_SECTIONS = [
  { key: 'criticalAlerts', label: '严重告警', tone: 'danger', name: a => a.title, date: 'lastOccurredAt',
    target: a => a.id && can('alerts.read') && ['查看告警', `#/alerts/${a.id}`] },
  { key: 'missedBackups', label: '备份超窗', tone: 'warning', name: a => a.taskName || a.title, date: 'lastOccurredAt',
    target: a => a.taskId ? ['查看任务', `#/tasks/${a.taskId}`] : a.id && can('alerts.read') && ['查看告警', `#/alerts/${a.id}`] },
  { key: 'problematicTasks', label: '预检异常', tone: 'warning', name: t => t.name, date: 'lastScanAt',
    target: t => t.id && ['检查任务', `#/tasks/${t.id}`] },
  { key: 'readyRestores', label: '恢复就绪', name: r => r.backupSetCode, date: 'requestedAt',
    target: r => r.id && can('backups.download') && ['核对恢复单', `#/restores/${r.id}`] },
  { key: 'pendingApprovalClients', label: '等待审批', name: c => c.hostname, date: 'createdAt' },
  { key: 'recentAutoEnrollments', label: '自动登记', name: c => c.hostname, date: 'createdAt' }
];
const can = permission => App.user?.permissions?.includes(permission);
const todoTotal = summary => TODO_SECTIONS.reduce((n, { key }) => n + summary[key].count, 0);
const validTime = value => typeof value === 'string' && Number.isFinite(Date.parse(value));

function panelTitle(title, action, href) {
  return `<header class="dashboard-section-head"><h2>${title}</h2>${href ? `<a href="${href}">${action}</a>` : ''}</header>`;
}

function renderTodoQueue(summary) {
  if (!summary || !todoTotal(summary)) return '';
  const list = [];
  for (const section of TODO_SECTIONS) {
    const { count, items } = summary[section.key];
    if (!count) continue;
    // 同一类的多项也要能看清是哪个对象。没有预览时保留真实计数和待办入口。
    for (const item of (items.length ? items.slice(0, count) : [{}])) {
      const [action, href] = section.target?.(item) || ['查看待办', '#/todo'];
      const date = item[section.date];
      const detail = [item.clientHostname, validTime(date) ? fmtDT(date).slice(5) : ''].filter(Boolean);
      list.push(`<a class="overview-action" data-focus="${esc(section.key + '-' + (item.id || section.name(item) || 'group'))}" href="${esc(href)}">
        <span class="overview-tag" data-tone="${section.tone || 'info'}">${section.label}</span>
        <span class="overview-object"><strong>${esc(section.name(item) || `${count} 项${section.label}`)}</strong>
          ${item.message ? `<span class="overview-reason">${esc(item.message)}</span>` : ''}
          ${detail.length ? `<small>${esc(detail.join('　'))}</small>` : ''}</span>
        <span class="overview-link">${action} <span aria-hidden="true">›</span></span></a>`);
      if (list.length === 3) break;
    }
    if (list.length === 3) break;
  }
  return `<section class="card" data-panel="queue">${panelTitle('优先处理', `全部待办（${todoTotal(summary)}）`, '#/todo')}
    ${list.join('')}</section>`;
}

function renderMatrix(summary) {
  const dates = summary.dates || [];
  const rows = summary.matrix || [];

  const head = dates.map(date => `<th class="day-head" scope="col"><time datetime="${esc(date)}">${dateLabel(date)}</time></th>`).join('');
  const heatRows = rows.map(row => `<tr>
    <td class="task-name"><a href="#/tasks/${esc(row.taskId)}">${esc(row.taskName)}</a><span class="sub">${esc(row.clientHostname || '')}</span></td>
    ${(row.days || []).map(day => {
      const info = dayStatus(day.status);
      const label = `${dateLabel(day.date)} ${info.label}${validCount(day.backupSetCount) ? '，' + day.backupSetCount + ' 个备份集' : ''}`;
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
  <details class="matrix-a11y" data-key="text"><summary>以文字表格查看（无障碍替代）</summary>
    <div class="matrix-scroll"><table><caption class="sr-only">任务 × 日期状态文字表格</caption><thead><tr><th scope="col">任务</th>${head}</tr></thead><tbody>${accessibleRows}</tbody></table></div>
  </details>`;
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

// 请求返回时间与卷采集时间是两个证据。旧版接口没有采集时间，只展示获取时间。
function capacityExpired(cap) {
  return validTime(cap?.measuredAt) && Date.now() - Date.parse(cap.measuredAt) > POLL_MS * 3;
}

function renderCapacity(cap, fetchedAt) {
  const volume = volumeUsage(cap);
  if (!volume || capacityExpired(cap)) return '';
  const { free, used, total, percent, label, critical } = volume;
  const summary = `已用 ${volumeBytes(used)} / ${volumeBytes(total)}`;
  const remaining = `剩余 ${volumeBytes(free)}`;
  const time = validTime(cap.measuredAt) ? `采集于 ${timeHtml(Date.parse(cap.measuredAt))}` : `获取于 ${timeHtml(fetchedAt)}`;
  return `<section class="card capacity-card${critical ? ' is-critical' : ''}" data-panel="capacity">
    <header class="dashboard-section-head"><h2>当前仓库卷</h2><small>服务账户可见空间</small></header>
    <div class="capacity-stat"><strong>${esc(label)}<small> 已用</small></strong><span class="capacity-free">${remaining}</span></div>
    <div class="capacity-meter" role="meter" aria-label="当前仓库卷已用比例" aria-valuemin="0" aria-valuemax="100"
      aria-valuenow="${percent}" aria-valuetext="${esc(label)}，${summary}，${remaining}"><span style="width:${percent}%"></span></div>
    <div class="capacity-caption">${summary}</div>
    ${validCount(cap.repositoryBytes) ? `<div class="capacity-logical">全部可用备份逻辑总量　<strong>${volumeBytes(cap.repositoryBytes)}</strong><small>可能跨卷，按文件大小合计</small></div>` : ''}
    <div class="capacity-caption">${time}</div>
  </section>`;
}

function evidence(name, title, note, body) {
  return `<section class="card" data-panel="${name}">
    <details data-key="${name}">
      <summary><strong>${title}</strong><span>${esc(note)}</span></summary>
      <div class="overview-detail">${body}</div>
    </details>
  </section>`;
}

// 日统计是稀疏数据。日期来自报表时区，只画真实记录，缺测日留空。
function renderTrend(data) {
  if (!data?.length) return '';
  const peak = Math.max(...data.map(d => d.count));
  const day = value => Date.parse(value.slice(0, 10)) / 86400000;
  const last = Math.max(...data.map(d => day(d.date)));
  const bars = data.map(d => {
    const label = `${dateLabel(d.date)} 入库 ${d.count} 个备份集`;
    return `<div class="overview-bar" style="grid-column:${14 - (last - day(d.date))}" title="${esc(label)}">
      <span>${d.count}</span><i style="height:${peak ? d.count / peak * 48 : 0}px"></i><span>${dateLabel(d.date)}</span></div>`;
  });
  return evidence('trend', '入库记录', `近 14 天入库 ${data.reduce((n, d) => n + d.count, 0)} 个备份集`,
    `<div class="overview-bars">${bars.join('')}</div><small>按备份集计数，包含入库后已删除的版本</small>　<a href="#/backups">查看备份集</a>`);
}

/* ── 在线客户端资源 ──
   "现在哪台机器吃紧"是运维每天都要回答的问题，此前只能一台台点进详情去看。
   排序不按名字：有告警的、内存最紧张的排最前，否则真正要看的那台会淹没在列表中间。 */
function renderClientResources(rows) {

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
          + (r.memoryTotalBytes && validCount(r.memoryAvailableBytes) && r.memoryAvailableBytes <= r.memoryTotalBytes ? `<span class="sub">${fmtBytes(r.memoryTotalBytes - r.memoryAvailableBytes)} / ${fmtBytes(r.memoryTotalBytes)}</span>` : '') },
      { l: 'Agent 内存', render: r => (r.agentMemoryBytes != null ? fmtBytes(r.agentMemoryBytes) : '—') },
      { l: '源盘可用', render: r => r.minSourceDiskFreePercent == null
          ? '<span class="sub">未采集</span>'
          : `<span${r.minSourceDiskFreePercent <= 10 ? ' class="cell-warn"' : ''}>${pct(r.minSourceDiskFreePercent)}</span><span class="sub mono">${esc(r.minSourceDiskName || '')}</span>` },
      { l: '告警', render: r => (r.activeAlertCount ? `<a href="#/alerts" class="cell-warn">${esc(r.activeAlertCount)}</a>` : '—') },
      // 与客户端列表同一口径：看的是最近一次**通信**而不只是心跳。
      // 同一台机器在两个页面上显示两个不同的「最后一次有动静」，比不显示更糟。
      { l: '最近通信', render: r => lastSeenCell(r) }
    ],
    rows, { rowKey: r => r.id });
}

const isStalled = r => r.stalled && !['paused', 'received', 'verifying'].includes(r.status);
function renderTransfers(rows) {
  if (!rows?.length) return '';
  const list = rows.slice(0, 3).map(r => {
    const name = [r.taskName, r.businessUnitName].filter(Boolean).join(' / ');
    const progress = Number.isFinite(r.percent) && r.percent >= 0 && r.percent <= 100;
    const size = validCount(r.uploadedBytes) && validCount(r.totalBytes) ? `${fmtBytes(r.uploadedBytes)} / ${fmtBytes(r.totalBytes)}` : '';
    const notes = [r.clientDisplayName || r.hostname, size, r.bytesPerSecond != null ? fmtRate(r.bytesPerSecond) : '',
      r.etaSeconds != null ? '剩余 ' + fmtDuration(r.etaSeconds) : ''].filter(Boolean);
    return `<div class="overview-transfer">
      <div><strong>${esc(name || r.clientDisplayName || r.hostname)}</strong>
        ${isStalled(r) ? '<strong class="cell-warn">疑似卡住</strong>' : status('upload_status', r.status)}
        ${progress ? `<b>${Number(r.percent.toFixed(1))}%</b>` : ''}</div>
      ${progress ? xferBar(r.percent, isStalled(r)) : ''}
      <small>${esc(notes.join('　'))}</small></div>`;
  });
  return `<section class="card" data-panel="transfers">${panelTitle('传输进度', `全部传输（${rows.length}）`, '#/transfers')}<div class="overview-streams">${list.join('')}</div></section>`;
}

// 每个来源独立保留最后一次成功响应。缓存仅属于当前视图，切页或重新登录不复用。
const validCount = n => Number.isSafeInteger(n) && n >= 0;
const rows = v => Array.isArray(v) && v.every(row => row && typeof row === 'object');
const sources = [
  ['clients', '客户端统计', 'reports/client-summary', v => validCount(v.totalClients) && rows(v.byStatus)
    && v.byStatus.every(row => validCount(row.count) && typeof row.value === 'string')
    && v.byStatus.reduce((sum, row) => sum + row.count, 0) === v.totalClients],
  ['backups', '入库趋势', 'reports/backup-summary', v => rows(v.dailyUploads)
    && v.dailyUploads.every(d => validTime(d.date) && validCount(d.count))],
  ['tasks', '任务与容量', 'reports/task-summary', v => validCount(v.totalTasks) && Array.isArray(v.dates)
    && v.dates.every(validTime) && rows(v.matrix) && v.matrix.every(row => rows(row.days)
      && row.days.length === v.dates.length && row.days.every(d => validTime(d.date)))],
  ['todo', '待办队列', 'reports/todo-summary', v => TODO_SECTIONS.every(({ key }) =>
    validCount(v[key]?.count) && rows(v[key].items))],
  ['resources', '客户端资源', 'clients/resource-overview?limit=50', rows],
  ['transfers', '正在传输', 'upload-sessions/active', rows],
  ['config', '配置备份', 'config-backup/status', v => typeof v.overdue === 'boolean'
    && (v.latestExportedAt ? validTime(v.latestExportedAt) && validCount(v.ageDays) : v.overdue)],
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
    case 'tasks': return `${d.totalTasks} 个任务${!volumeUsage(d.capacity) ? '，容量未知' : capacityExpired(d.capacity) ? '，容量过期' : ''}`;
    case 'todo': return `${todoTotal(d)} 项`;
    case 'resources': return d.length ? `展示 ${d.length} 台` : '无上报记录';
    case 'transfers': return d.length ? `${d.length} 条` : '当前无传输';
    case 'config': return !d.latestExportedAt ? '未检测到配置包' : `${d.overdue ? '已超期' : '未超期'}，${d.ageDays === 0 ? '24 小时内' : d.ageDays + ' 天前'}导出`;
    case 'notify': return d.configured ? '已配置' : '未配置';
    case 'backups': return d.dailyUploads.length ? '已更新' : '近 14 天无记录';
  }
}

function renderSources(state, missing) {
  const lines = sources.map(([key, name]) => {
    const s = state[key];
    const time = s.at ? `最近获取 ${timeHtml(s.at)}` : '';
    return `<li data-source="${key}"${s.issue ? ' class="source-issue"' : ''}>
      <span>${name} · ${esc(sourceLabel(key, s))}</span><small>${time}</small></li>`;
  });
  return `<details class="dashboard-sources" data-key="sources">
      <summary>查看来源状态与时间</summary><ul>${lines.join('')}</ul>
    </details>${missing.length ? `<div class="overview-issues">
      <strong>数据未更新</strong>
      <span>${missing.map(([key, name]) => `${name}（${state[key].issue}）`).join('、')}</span>
      <button class="small" data-retry-sources>重试未更新来源</button></div>` : ''}`;
}

// 仅将失败前的线索保留在来源说明处。快照不产生实时卡片、计数或可操作链接。
function historyText({ todo, tasks }) {
  const lines = [];
  if (todo.issue && todo.data && todoTotal(todo.data)) {
    const names = TODO_SECTIONS.flatMap(s => todo.data[s.key].items.map(s.name)).filter(Boolean).slice(0, 3);
    if (names.length) lines.push(`待办 ${timeHtml(todo.at)}　${esc(names.join('、'))}`);
  }
  const cap = tasks.data?.capacity;
  if ((tasks.issue || capacityExpired(cap)) && volumeUsage(cap)) {
    const measured = validTime(cap.measuredAt) ? Date.parse(cap.measuredAt) : tasks.at;
    lines.push(`仓库卷 ${timeHtml(measured)}　当时剩余 ${volumeBytes(cap.diskFreeBytes)}`);
  }
  return lines.length ? `<p class="source-history">历史数据，仅供核对　${lines.join('　')}</p>` : '';
}

const current = s => s.issue ? null : s.data;

function renderSummary(state) {
  const { clients, tasks, todo, transfers, config, notify } = state;
  const client = current(clients), task = current(tasks), queue = current(todo);
  const oldVolume = capacityExpired(task?.capacity);
  const volume = !oldVolume && volumeUsage(task?.capacity);
  const count = queue && todoTotal(queue);
  const missing = sources.filter(([key]) => state[key].issue);
  const offline = byValue(client?.byStatus, 'offline') + byValue(client?.byStatus, 'suspected_offline');
  const cert = byValue(client?.byStatus, 'certificate_expired');
  const stalled = current(transfers)?.filter(isStalled).length;
  const critical = queue?.criticalAlerts.count;
  const missed = queue?.missedBackups.count;
  const unconfigured = current(notify)?.configured === false;
  const configDue = current(config)?.overdue;
  const risk = [];
  if (critical) risk.push(`${critical} 条严重告警未确认`);
  if (missed) risk.push(`${missed} 项备份超窗`);
  if (volume?.critical) risk.push(`仓库卷空间紧张，剩余 ${volumeBytes(volume.free)}`);
  if (queue?.problematicTasks.count) risk.push(`${queue.problematicTasks.count} 个任务预检异常`);
  if (offline) risk.push(`${offline} 台离线或疑似离线`);
  if (cert) risk.push(`${cert} 台证书过期`);
  if (stalled) risk.push(`${stalled} 条传输疑似卡住`);
  const activeAlerts = current(state.resources)?.filter(r => r.activeAlertCount > 0).length;
  if (activeAlerts && !critical && !missed) risk.push(`${activeAlerts} 台客户端有活动告警`);
  if (todo.issue) risk.push('待办未核实');
  if (missing.length) risk.push(`${missing.length} 个来源未核实`);
  if (task && !volume) risk.push(oldVolume ? '磁盘容量数据过期' : '磁盘容量未知');
  if (unconfigured) risk.push('通知渠道未配置');
  if (configDue) risk.push(config.data.latestExportedAt ? '配置备份已超期' : '未检测到配置包');

  const empty = client?.totalClients === 0 && task?.totalTasks === 0;
  const stats = [];
  if (empty) stats.push('尚无监控对象');
  else {
    if (client?.totalClients) stats.push(`${byValue(client.byStatus, 'online')} 台在线`);
    if (task?.totalTasks) stats.push(`${task.totalTasks} 个备份任务`);
  }
  if (validTime(task?.lastSuccessfulUploadAt)) stats.push(`最近可用备份入库 ${fmtDT(task.lastSuccessfulUploadAt)}`);
  if (config.unsupported) stats.push('配置备份当前部署不适用');
  const level = critical || volume?.critical ? 'danger' : risk.length || count ? 'warning' : 'neutral';
  const title = risk.shift() || (empty ? stats.shift() : count ? `${count} 项需要关注` : '暂无已知待办');
  if (count && title !== `${count} 项需要关注`) stats.unshift(`待办中有 ${count} 项需要关注`);
  const successful = Object.values(state).filter(s => !s.issue && s.at).map(s => s.at);
  // 局部重试不能把所有来源的时间推进到最新一笔。
  const time = successful.length ? `${successful.length} 个来源已更新，最早 ${timeHtml(Math.min(...successful))}` : '暂无最新数据';
  const hints = [];
  if (task && !oldVolume && (!volume || volume.critical)) hints.push(can('system.manage')
    ? '<a href="#/settings">检查存储设置</a>' : '联系管理员检查仓库卷');
  if (offline || cert || activeAlerts && !critical && !missed) hints.push('<a href="#/clients">检查客户端</a>');
  if (stalled) hints.push('<a href="#/transfers">检查传输</a>');
  if (configDue) hints.push('<a href="#/settings">核对配置包与异机副本</a>');
  if (unconfigured) hints.push(can('system.manage') ? '<a href="#/notifications/settings">配置通知渠道</a>' : '请管理员配置通知渠道');
  if (empty && !count) hints.push('<a href="#/clients">查看客户端接入方式</a>');
  if (!hints.length && !count && !missing.length) hints.push('<a href="#/todo">核对待办</a>');
  const mark = level === 'neutral'
    ? '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'
    : '<path d="M10.3 4a2 2 0 0 1 3.4 0l8.3 14a2 2 0 0 1-1.7 3H3.7A2 2 0 0 1 2 18zM12 9v4m0 3v.3"/>';
  return `<div class="dashboard-statusbar overview-summary" data-tone="${level}">
      <div class="overview-headline">
        <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true" stroke="currentColor" stroke-width="2" stroke-linecap="round" fill="none">${mark}</svg>
        <h1>${title}</h1>
      </div>
      <div class="overview-fresh"><span>${time}</span>
        <button class="small" data-refresh-overview>立即刷新</button></div>
      ${level !== 'neutral' ? `<div class="status-warning">${risk.map(r => `<span>${r}</span>`).join('')}${hints.join('')}</div>` : ''}
      <div class="status-meta">${stats.map(t => `<span>${t}</span>`).join('')}${level === 'neutral' ? hints.join('') : ''}</div>
    </div>
    ${renderSources(state, missing)}${historyText(state)}`;
}

// 同一段内容不变时保留原 DOM。其他段刷新时依照稳定对象和区域恢复交互上下文。
function updatePanel(root, name, html) {
  const node = root.querySelector(`[data-panel="${name}"]`);
  if (!html) { node?.remove(); return; }
  if (node?.rendered === html) return;
  const template = document.createElement('template');
  template.innerHTML = html;
  const next = template.content.firstElementChild;
  next.rendered = html;
  if (node) {
    for (const detail of node.querySelectorAll('details[open]')) {
      const target = next.querySelector(`details[data-key="${detail.dataset.key}"]`);
      if (target) target.open = true;
    }
    const scroll = [...node.querySelectorAll('.matrix-scroll, .overview-table')].map(el => el.scrollLeft);
    node.replaceWith(next);
    next.querySelectorAll('.matrix-scroll, .overview-table').forEach((el, i) => { el.scrollLeft = scroll[i] || 0; });
  } else {
    const order = ['queue', 'capacity', 'transfers', 'matrix', 'resources', 'trend'];
    const sibling = [...root.children].find(el => order.indexOf(el.dataset.panel) > order.indexOf(name));
    root.insertBefore(next, sibling || null);
  }
}

// 同一任务在矩阵与文字表格都有链接。按区域、展开层级、行和操作一起定位。
function focusKey(el) {
  return JSON.stringify([el.tagName, el.closest('details')?.dataset.key, el.closest('tr')?.dataset.rowKey,
    el.dataset.focus || el.getAttribute('href') || el.getAttribute('aria-label') ||
      (el.hasAttribute('data-retry-sources') ? 'retry' : el.className)]);
}

// 只在浏览器回到发起跳转的历史条目时恢复，不影响从侧栏新开的概览。
function rememberOverview(view, link) {
  const overview = {
    panel: link.closest('[data-panel]')?.dataset.panel,
    key: focusKey(link),
    top: view.scrollTop,
    expanded: [...view.querySelectorAll('details[open]')].map(el => el.dataset.key),
    left: [...view.querySelectorAll('.matrix-scroll, .overview-table')].map(el => el.scrollLeft)
  };
  history.replaceState({ ...history.state, overview }, '');
}

function resumeOverview(view) {
  const pos = history.state?.overview;
  if (!pos || document.activeElement !== document.body) return;
  for (const el of view.querySelectorAll('details[data-key]')) el.open = pos.expanded.includes(el.dataset.key);
  view.querySelectorAll('.matrix-scroll, .overview-table').forEach((el, i) => { el.scrollLeft = pos.left[i] || 0; });
  view.scrollTop = pos.top;
  const panel = [...view.querySelectorAll('[data-panel]')].find(el => el.dataset.panel === pos.panel);
  const target = [...panel?.querySelectorAll('a[href]') || []].find(el => focusKey(el) === pos.key);
  // 轮询后对象可能已经消失，不把焦点交给同一行的新对象。
  (target || panel?.querySelector('summary') || view.querySelector('[data-refresh-overview]'))?.focus({ preventScroll: true });
}

function restoreFocus(view, trigger) {
  if (!view.isConnected) return;
  let target = trigger;
  if (!trigger?.isConnected || trigger === document.body) {
    const name = trigger?.closest('[data-panel]')?.dataset.panel;
    const panel = name && view.querySelector(`[data-panel="${name}"]`);
    const controls = panel?.querySelectorAll('button, summary, a, [tabindex]') || [];
    target = [...controls].find(el => focusKey(el) === focusKey(trigger))
      || panel?.querySelector('summary, a') || view.querySelector('.dashboard-sources summary');
  }
  target?.focus({ preventScroll: true });
}

function bindOverviewDialog(view, layout, overlay) {
  const trigger = document.activeElement;
  overlay.querySelector('h3').id = 'overview-dialog-title';
  overlay.querySelector('.modal').setAttribute('aria-labelledby', 'overview-dialog-title');
  layout.inert = true;
  overlay.querySelector('[data-close]').focus();
  overlay.addEventListener('keydown', event => {
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      closeModal(overlay);
    } else if (event.key === 'Tab') {
      const controls = [...overlay.querySelectorAll('button:enabled,a[href],input:enabled,select:enabled,textarea:enabled,[tabindex="0"]')]
        .filter(el => el.getClientRects().length);
      const first = controls[0], last = controls.at(-1);
      if (document.activeElement === (event.shiftKey ? first : last)) {
        event.preventDefault();
        (event.shiftKey ? last : first)?.focus();
      }
    }
  });
  const dismiss = () => closeModal(overlay);
  window.addEventListener('hashchange', dismiss, { once: true });
  overlay.addEventListener('bm:dismiss', () => {
    window.removeEventListener('hashchange', dismiss);
    layout.inert = false;
    restoreFocus(view, trigger);
  }, { once: true });
}

function renderOverview(view, state) {
  const active = document.activeElement;
  const focused = view.contains(active);
  const scroll = view.scrollTop;
  const primary = view.querySelector('.overview-primary');
  const firstPaint = !view.querySelector('.dashboard-sources');
  const more = view.querySelector('.overview-evidence');
  const task = current(state.tasks);
  const resources = current(state.resources)?.filter(r => [r.cpuPercent, r.memoryPercent, r.minSourceDiskFreePercent,
    r.agentMemoryBytes].some(Number.isFinite) || r.memoryTotalBytes && r.memoryAvailableBytes != null);
  const matrix = task?.dates.length && task.matrix.length;
  const failures = matrix && task.matrix.filter(row => row.days.some(day => day.status === 'failed')).length;
  const alerts = resources?.filter(r => r.activeAlertCount > 0).length;
  updatePanel(view.querySelector('.overview-intro'), 'summary', `<section data-panel="summary">${renderSummary(state)}</section>`);
  if (firstPaint && primary.clientWidth >= 1660) view.querySelector('.dashboard-sources').open = true;
  const announcement = [view.querySelector('h1').innerText, view.querySelector('.status-warning')?.innerText,
    view.querySelector('.overview-issues span')?.innerText].filter(Boolean).join('，');
  const live = view.querySelector('[role="status"]');
  if (live.textContent !== announcement) live.textContent = announcement;
  updatePanel(primary, 'queue', renderTodoQueue(current(state.todo)));
  updatePanel(primary, 'capacity', renderCapacity(task?.capacity, state.tasks.at));
  updatePanel(primary, 'transfers', renderTransfers(current(state.transfers)));
  updatePanel(more, 'matrix', matrix ? evidence('matrix', '备份时序',
    failures ? `近 14 天有 ${failures} 个任务出现失败` : `近 14 天共 ${task.matrix.length} 个任务`,
    renderMatrix(task)) : '');
  updatePanel(more, 'resources', resources?.length ? evidence('resources', '客户端资源',
    alerts ? `${alerts} 台有活动告警` : `${resources.length} 台有指标`,
    `<div class="overview-table" role="region" tabindex="0" aria-label="客户端资源明细">${renderClientResources(resources)}</div>`) : '');
  updatePanel(more, 'trend', renderTrend(current(state.backups)?.dailyUploads));

  if (focused && !active.isConnected) restoreFocus(view, active);
  view.scrollTop = scroll;
}

// 小屏主导航在文档流中展开，既不浮在正文上，也不写入桌面侧栏偏好。
function setupOverviewNavigation(layout) {
  const toggle = layout.querySelector('.topbar-menu');
  const nav = layout.querySelector('.sidebar');
  const screen = matchMedia('(max-width:720px)');
  nav.id = 'overview-nav';
  toggle.removeAttribute('data-ui-action');
  toggle.setAttribute('aria-controls', nav.id);
  toggle.setAttribute('aria-expanded', 'false');
  function setOpen(open) {
    nav.toggleAttribute('data-mobile-open', open);
    toggle.setAttribute('aria-expanded', String(open));
    if (open) nav.querySelector('a.active').focus();
    else if (screen.matches) toggle.focus();
  }
  toggle.addEventListener('click', () => setOpen(!nav.hasAttribute('data-mobile-open')));
  nav.addEventListener('click', e => {
    if (screen.matches && e.target.closest('a')) setOpen(false);
  });
  layout.addEventListener('keydown', e => {
    // 让链接和按钮的原生 Enter 优先于列表快捷键。
    if (e.key === 'Enter' && e.target.closest('button, summary, a')) e.stopPropagation();
    if (e.key === 'Escape' && screen.matches && nav.hasAttribute('data-mobile-open')) {
      e.stopPropagation();
      setOpen(false);
    }
  });
  const reset = event => {
    // 与值守页一致，切换宽度后延迟到达的通知不应关闭刚展开的导航。
    if (event.matches && nav.hasAttribute('data-mobile-open')) return;
    nav.removeAttribute('data-mobile-open');
    toggle.setAttribute('aria-expanded', 'false');
    if (screen.matches && nav.contains(document.activeElement)) toggle.focus();
  };
  screen.addEventListener('change', reset);
  window.addEventListener('hashchange', () => screen.removeEventListener('change', reset), { once: true });
}

LOADERS.overview = () => $('#view')?.refreshOverview?.();

export async function vDashboard() {
  const onOverview = () => location.hash.replace(/^#\/?/, '').split('/')[0] === 'overview';
  if (!onOverview()) return;
  $('#app').innerHTML = shell('overview', '概览', `<div class="overview-intro">${loading()}</div>
    <span class="sr-only" role="status"></span><div class="overview-primary"></div><div class="overview-evidence"></div>`);
  const view = $('#view');
  const layout = view.closest('.layout');
  layout.classList.add('overview-layout');
  setupOverviewNavigation(layout);
  view.onModalOpen = overlay => bindOverviewDialog(view, layout, overlay);
  let state = {};
  let inFlight = false;
  const active = () => view.isConnected && onOverview();

  async function update(retryOnly = false) {
    if (!active() || inFlight) return;
    inFlight = true;
    const button = view.querySelector(retryOnly ? '[data-retry-sources]' : '[data-refresh-overview]');
    button?.setAttribute('aria-busy', 'true');
    try {
      const selected = sources.filter(([key]) => !retryOnly || state[key]?.issue);
      const updates = await Promise.all(selected.map(async spec =>
        [spec[0], await readSource(spec, state[spec[0]])]));
      if (!active()) return;
      if (!state.todo) view.querySelector('.overview-intro').replaceChildren();
      state = { ...state, ...Object.fromEntries(updates) };
      renderOverview(view, state);
    } finally {
      button?.removeAttribute('aria-busy');
      inFlight = false;
      if (active()) schedulePoll('overview', LOADERS.overview, POLL_MS);
    }
  }

  view.refreshOverview = () => update();
  view.addEventListener('click', event => {
    const link = event.target.closest('a[href^="#/"]');
    if (link && !event.defaultPrevented && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey)
      rememberOverview(view, link);
    if (event.target.closest('[data-retry-sources]')) update(true);
    if (event.target.closest('[data-refresh-overview]')) update();
  });
  clearInterval(App.freshnessTimer);
  const timer = setInterval(() => {
    if (!active()) { clearInterval(timer); return; }
    let expired = false;
    for (const s of Object.values(state)) {
      if (!s.issue && s.at && Date.now() - s.at > POLL_MS * 3) {
        s.issue = '数据过期';
        expired = true;
      }
    }
    const oldVolume = view.querySelector('.capacity-card') && capacityExpired(state.tasks?.data?.capacity);
    if (expired || oldVolume) renderOverview(view, state);
  }, 1000);
  App.freshnessTimer = timer;
  await update();
  if (active()) resumeOverview(view);
}
