import {
  esc, L, fmtBytes, fmtDT, fmtDuration, fmtRate, relTime, status, tableHtml, clientName,
  clientCaps, actBtn, ipDetailRows, laterOf, osCell
} from '../ui.js';
import { can } from '../duty.js';

const sessionLabels = {
  active: '活动', connected: '已连接', disconnected: '已断开', idle: '空闲',
  listen: '监听', reset: '重置', down: '不可用', init: '初始化', unknown: '未知'
};

const valid = n => Number.isFinite(n) && n >= 0;
const time = t => Number.isFinite(Date.parse(t));
const ratio = n => valid(n) && n <= 100;
const percent = n => `${n.toFixed(1)}%`;

export function activity(r) {
  // 这里查询的是服务器上的活动会话和未完成指令，可能还在等客户端领取。
  if (r.runtimeState === 'uploading') {
    const count = valid(r.activeUploadCount) ? ` ${r.activeUploadCount}` : '';
    return `<a href="#/transfers" data-focus="sessions-${esc(r.id)}">传输会话${count} ↗</a>`;
  }
  if (r.runtimeState === 'working') return `未完成指令${valid(r.runningCommandCount) ? ' ' + r.runningCommandCount : ''}`;
  return r.status === 'online' && r.runtimeState === 'idle' ? '无在途任务' : '';
}

function freePercent(d) {
  return valid(d.freeBytes) && valid(d.totalBytes) && d.totalBytes > 0 && d.freeBytes <= d.totalBytes
    ? d.freeBytes / d.totalBytes * 100 : null;
}

function readings(d, m) {
  const cards = [];
  const add = (title, main, note) => cards.push(`<section class="runtime-kpi"><span>${title}</span>
    <strong>${esc(main)}</strong>${note ? `<small>${esc(note)}</small>` : ''}</section>`);
  if (ratio(m.cpuPercent)) add('系统 CPU', percent(m.cpuPercent),
    ratio(m.agentCpuPercent) ? `Agent CPU ${percent(m.agentCpuPercent)}` : '');
  if (ratio(m.memoryPercent)) add('系统内存', percent(m.memoryPercent), valid(m.memoryAvailableBytes)
    ? `${fmtBytes(m.memoryAvailableBytes)} 可用` + (valid(m.memoryTotalBytes) ? ` / ${fmtBytes(m.memoryTotalBytes)}` : '') : '');
  const disk = (d.disks || []).filter(x => x.isSourceVolume && freePercent(x) != null)
    .sort((a, b) => freePercent(a) - freePercent(b))[0];
  if (disk) add('源盘最低可用率', `${disk.driveName} ${percent(freePercent(disk))}`,
    `${fmtBytes(disk.freeBytes)} 可用 · ${time(disk.sampledAt) ? fmtDT(disk.sampledAt) : '采样时间未知'}`);
  if (valid(m.agentUptimeSeconds)) add('Agent 运行时长', duration(m.agentUptimeSeconds),
    valid(m.agentMemoryBytes) ? `占用内存 ${fmtBytes(m.agentMemoryBytes)}` : '');
  return cards.length ? `<div class="runtime-kpis">${cards.join('')}</div>` : '';
}

function duration(s) {
  if (!valid(s)) return '—';
  if (s < 3600) return fmtDuration(s);
  const days = Math.floor(s / 86400);
  return (days ? `${days} 天 ` : '') + `${Math.floor(s / 3600) % 24} 小时 ${Math.floor(s / 60) % 60} 分`;
}

// 同一设备、同一时间窗。缺字段直接断线，连续缺报不把两个孤立点连成趋势。
// 两倍以上典型心跳间距只用于断开绘图，不用来推断客户端离线。
function trends(history) {
  if (!Array.isArray(history?.points)) return `<div class="notice warning">资源历史${esc(history?.error || '暂不可用')}</div>`;
  const points = history.points.map(p => ({ ...p, t: Date.parse(p?.receivedAt) }));
  const dated = points.filter(p => Number.isFinite(p.t));
  if (dated.length < 2) return '<p class="notice">最近 24 小时内有效采样不足两个，暂无资源趋势。</p>';
  const gaps = dated.slice(1).map((p, i) => p.t - dated[i].t).filter(n => n > 0).sort((a, b) => a - b);
  const gap = 2 * gaps[Math.floor((gaps.length - 1) / 2)];
  const start = time(history.from) ? Date.parse(history.from) : dated[0].t;
  const end = time(history.to) ? Date.parse(history.to) : dated.at(-1).t;
  if (!(end > start)) return '<p class="notice">采样时间范围不可用</p>';

  function chart(key, title, color, format) {
    const series = [];
    let segment = [], last;
    for (const p of points) {
      const n = p[key];
      if (!Number.isFinite(p.t) || p.t < start || p.t > end || !(format === percent ? ratio(n) : valid(n))) {
        segment = [];
        continue;
      }
      if (!segment.length || p.t <= last.t || p.t - last.t > gap) {
        segment = [];
        series.push(segment);
      }
      segment.push(p);
      last = p;
    }
    const values = series.flat().map(p => p[key]);
    if (values.length < 2) return '';
    const peak = Math.max(...values);
    const ceiling = format === percent ? 100 : Math.max(1, peak);
    const xy = p => [((p.t - start) * 628 / (end - start) + 6).toFixed(2), (142 - p[key] / ceiling * 134).toFixed(2)];
    const lines = series.map(group => {
      const [x, y] = xy(group[0]);
      return group.length === 1
        ? `<circle class="runtime-line ${color}" cx="${x}" cy="${y}" r="2" />`
        : `<polyline class="runtime-line ${color}" points="${group.map(p => xy(p).join(',')).join(' ')}" />`;
    }).join('');
    return `<section class="runtime-chart">
      <div class="runtime-chart-title"><b>${title}</b><span>最近有效 ${format(last[key])} · ${fmtDT(last.receivedAt).slice(5, 16)}</span></div>
      <svg viewBox="0 0 640 150" preserveAspectRatio="none" role="img" aria-label="${title}历史趋势，峰值 ${format(peak)}">
        ${[8, 75, 142].map(y => `<line class="runtime-grid-line" x1="6" y1="${y}" x2="634" y2="${y}" />`).join('')}
        ${lines}
      </svg>
      <div class="runtime-chart-axis"><span>${fmtDT(new Date(start)).slice(5, 16)}</span><span>峰值 ${format(peak)}</span><span>${fmtDT(new Date(end)).slice(5, 16)}</span></div>
    </section>`;
  }
  const html = chart('cpuPercent', '系统 CPU', 'cpu', percent) + chart('memoryPercent', '系统内存', 'memory', percent)
    + chart('agentMemoryBytes', 'Agent 内存', 'agent-memory', fmtBytes) + chart('networkReceiveBps', '网络接收', 'network', fmtRate);
  return html ? `<div class="runtime-chart-grid">${html}</div>` : '<p class="notice">暂无足够的有效采样，无法绘制趋势。</p>';
}

function sessionState(value) {
  return sessionLabels[value] || value || '—';
}

/* 实际状态必须跟「期望」比着看，而不是单看是不是 running。
   期望 stopped 的服务真的停着，那是正常，之前一律标红是在制造假警报；
   而被停用监控（enabled=false）的行不该显示成故障。 */
function serviceActual(row, online) {
  const actual = row.actualState;
  if (!actual) return '<span class="sub">尚未采样</span>';
  const label = L.service_actual[actual] || actual;
  if (row.enabled === false) return `<span class="sub">${esc(label)}（已停用监控）</span>`;
  if (!online) return `${esc(label)}（历史）`;
  const matched = actual === row.expectedState;
  return matched
    ? `<span class="status status--ok">${esc(label)}</span>`
    : `<span class="status status--err pill">${esc(label)}</span>`;
}

function renderTables(detail, caps) {
  const sessions = detail.userSessions || [];
  const services = detail.monitoredServices || [];
  return `<div class="runtime-detail-grid">
    ${sessions.length ? `<section class="card runtime-detail-card"><div class="runtime-card-head"><h3>Windows 登录会话快照</h3><span>${sessions.length} 个</span></div>${tableHtml([
      { l: '用户', render: r => `<b>${esc([r.domain, r.username].filter(Boolean).join('\\') || '—')}</b><span class="sub">会话 ${esc(r.sessionId)}</span>` },
      { l: '状态', render: r => `<span class="runtime-session ${detail.status === 'online' && r.state === 'active' ? 'active' : ''}">${esc(sessionState(r.state))}</span>` },
      { l: '来源', render: r => `${esc(r.clientName || '本机')}<span class="sub">${esc(r.clientAddress || (r.isRemote ? '远程' : '本地'))}</span>` },
      { l: '登录时间', render: r => fmtDT(r.logonAt) },
      { l: '采样', render: r => relTime(r.sampledAt) }
    ], sessions)}</section>` : ''}
    <section class="card runtime-detail-card">
      <div class="runtime-card-head">
        <h3>关键 Windows 服务</h3>
        <span>${services.length ? services.length + ' 项' : ''}
          ${can('clients.manage') ? actBtn({
            label: '＋ 添加', view: 'clients', action: 'addService', id: detail.id,
            allowed: caps.canDispatch, why: caps.whyDispatch, hint: caps.whyDispatch
          }) : ''}
        </span>
      </div>${tableHtml([
      { l: '服务', render: r => `${esc(r.displayName)}<span class="sub mono">${esc(r.serviceName)}</span>` },
      { l: '期望', render: r => esc(L.service_expected[r.expectedState] || r.expectedState || '—') },
      { l: '实际', render: r => serviceActual(r, detail.status === 'online') },
      { l: '采样', render: r => relTime(r.lastSampledAt) },
      ...(can('clients.manage') ? [{ l: '操作', render: r => `<button class="small" data-ui-action="act" data-view="clients" data-action="editService" data-id="${esc(detail.id)}:${esc(r.definitionId)}">编辑</button>
        <button class="small" data-ui-action="act" data-view="clients" data-action="delService" data-id="${esc(detail.id)}:${esc(r.definitionId)}">移除</button>` }] : [])
    ], services, { empty: '<p class="notice">未配置关键服务</p>' })}</section>
  </div>`;
}

export function renderClientRuntimeDetail(detail, history) {
  const metrics = detail.lastMetrics || {};
  const caps = clientCaps(detail);
  const alert = detail.activeAlertCount;
  const names = detail.activeUploadTaskNames?.join('、');
  const seen = laterOf(detail.lastSeenAt, detail.lastHeartbeatAt);
  const online = detail.status === 'online';
  const old = Date.parse(metrics.receivedAt) < Date.parse(detail.lastHeartbeatAt);
  const taken = time(metrics.receivedAt);
  const measured = Object.entries(metrics).some(([key, n]) => key !== 'receivedAt' && valid(n));
  const timestamp = (label, t, fallback) => `<div><span>${label}</span><strong>${time(t) ? fmtDT(t) : fallback}</strong>
    ${time(t) ? relTime(t) : ''}</div>`;
  const note = !online ? '实时资源未知，已有读数和服务状态仅供历史核对。'
    : old ? '最近采样早于最近心跳，请核对采样时间。' : '';
  const sampling = measured && !taken ? '采样时间未知' : '暂无采样';

  return `<section class="duty-head">
    <div>
      <div class="duty-title"><h1>${esc(clientName(detail))}</h1>${status('client_status', detail.status)}
        ${activity(detail)}${names ? `<span>${esc(names)}</span>` : ''}
        ${valid(alert) ? `<span class="${alert ? 'cell-warn' : ''}">活动告警 ${alert}</span>` : ''}</div>
      <div class="runtime-subtitle">${esc(detail.hostname)} · ${osCell(detail)} ${esc(detail.architecture || '')}</div>
    </div>
    ${can('clients.manage') ? actBtn({ label: '请求刷新指标', view: 'clients', action: 'metrics', id: detail.id, small: false,
      allowed: caps.canDispatch, why: caps.whyDispatch, hint: caps.whyDispatch || '下发指令后，等待下次心跳上报' }) : ''}
    <div class="runtime-times">
      ${timestamp('最后通信', seen, '暂无通信记录')}
      ${timestamp('最近心跳', detail.lastHeartbeatAt, '暂无心跳')}
      ${timestamp('最近采样 · 服务端接收', metrics.receivedAt, sampling)}
    </div>
    ${note || (!measured && taken) ? `<p>${note}${!measured && taken ? ' 本次心跳无资源读数。' : ''}</p>` : ''}
  </section>
  ${readings(detail, metrics)}
  <div class="runtime-content-grid">
    <section class="card runtime-trends">
      <div class="runtime-card-head"><h2>资源趋势</h2><span>最近 24 小时 · 按接收时间</span></div>
      ${trends(history)}
    </section>
      <section class="card runtime-meta"><div class="runtime-card-head"><h2>设备信息</h2></div><div class="kv">
        ${ipDetailRows(detail)}
        <div class="row"><div class="k">Agent 版本</div><div class="v">${esc(detail.agentVersion || '—')}</div></div>
        <div class="row"><div class="k">机器 ID</div><div class="v mono">${esc(detail.machineId || '—')}</div></div>
        <div class="row"><div class="k">系统运行时长</div><div class="v">${duration(metrics.systemUptimeSeconds)}</div></div>
        <div class="row"><div class="k">证书有效期</div><div class="v">${fmtDT(detail.certificateExpiresAt)}</div></div>
        <div class="row"><div class="k">时钟偏移</div><div class="v">${detail.timeOffsetSeconds != null ? `${esc(detail.timeOffsetSeconds)} 秒` : '—'}</div></div>
      </div></section>
    </div>
    ${detail.disks?.length ? `<section class="card runtime-detail-card"><div class="runtime-card-head"><h2>磁盘快照</h2><span>${detail.disks.length} 个盘</span></div>${tableHtml([
      { l: '盘符', render: r => `<b>${esc(r.driveName)}</b>${r.isSourceVolume ? '<span class="runtime-source-tag">备份源</span>' : ''}` },
      { l: '卷标 / 文件系统', render: r => `${esc(r.volumeLabel || '—')}<span class="sub">${esc(r.filesystem || '—')}</span>` },
      { l: '总容量', num: true, render: r => fmtBytes(r.totalBytes) },
      { l: '可用', num: true, render: r => fmtBytes(r.freeBytes) },
      { l: '可用率', num: true, render: r => freePercent(r) == null ? '—' : percent(freePercent(r)) },
      { l: '采样', render: r => relTime(r.sampledAt) }
    ], detail.disks)}</section>` : ''}
    ${!detail.disks?.length || !detail.userSessions?.length ? `<p class="notice">暂无${[!detail.disks?.length && '磁盘', !detail.userSessions?.length && 'Windows 登录会话'].filter(Boolean).join('、')}快照</p>` : ''}
    ${renderTables(detail, caps)}
    <details class="card runtime-technical"><summary data-focus="technical">技术字段与诊断</summary><div class="kv">
      <div class="row"><div class="k">配置版本</div><div class="v">${esc(detail.lastConfigVersion ?? '—')}</div></div>
      <div class="row"><div class="k">审批时间</div><div class="v">${fmtDT(detail.approvedAt)}</div></div>
      <div class="row"><div class="k">证书指纹</div><div class="v mono">${esc(detail.certificateThumbprint || '—')}</div></div>
      <div class="row"><div class="k">更新时间</div><div class="v">${fmtDT(detail.updatedAt)}</div></div>
    </div></details>`;
}
