/* js/views/endpoints.js —— 业务系统探测

   被监控的 Windows 服务回答「进程在不在」，这一页回答「业务用不用得了」。
   两者不能互相替代：这类系统最常见的故障形态恰恰是**进程好好的、业务已经用不了**——
   Tomcat 活着但 webapp 已经 OOM、U8 的加密狗掉了、数据库连接池耗尽。
   服务状态对这些一律显示正常。 */
import { api } from '../api.js';
import { App, LOADERS } from '../state.js';
import {
  $, esc, fmtDT, relText, tableHtml, emptyState, skeleton,
  toast, errToast, confirmModal, openModal, closeModal
} from '../ui.js';
import { loading } from '../app.js';
import { can, mountDuty, pollDuty, repaint, failure } from '../duty.js';

/* 20 秒：探测最短间隔是 10 秒、常用 60 秒，这个节奏足够让列表跟上，
   又不会让一页开着的浏览器每秒去敲一次服务端。 */
const POLL_MS = 20000;

const states = {
  down: ['异常', 'err'], stale: ['采样过旧', 'wait'], unknown: ['状态未知', 'mut'],
  new: ['尚未探测', 'mut'], up: ['正常', 'ok'], off: ['已停用', 'mut']
};

// 配置修改会清空 LastProbedAt，不能继续采用旧规则的状态和延迟。
// 时间窗口只用于界面提醒，不参与服务端告警判定。
function classify(r) {
  if (r.enabled === false) return 'off';
  if (!r.enabled) return 'unknown';
  if (!r.lastProbedAt) return 'new';
  const age = (Date.now() - Date.parse(r.lastProbedAt)) / 1000;
  if (!Number.isFinite(age) || age < 0 || !(r.intervalSeconds > 0 && r.timeoutSeconds > 0)) return 'unknown';
  if (age > Math.max(60, r.intervalSeconds * 2 + r.timeoutSeconds)) return 'stale';
  return ['up', 'down'].includes(r.lastStatus) ? r.lastStatus : 'unknown';
}

function sample(r) {
  const [text, tone] = states[r.state];
  const valid = !['off','new','unknown'].includes(r.state);
  const previous = r.state === 'stale' ? ({ up: '上次正常', down: '上次异常' }[r.lastStatus] || '上次状态未知') + ' · ' : '';
  const latency = Number.isFinite(r.lastLatencyMs) ? `${r.lastLatencyMs} ms` : '耗时未知';
  return `<span class="status status--${tone} pill">${text}</span>`
    + (valid ? `<span class="sub">${previous}${latency}</span>` : '');
}

function evidence(r) {
  const alert = r.alertOnFailure ? `连续 ${esc(r.failureThreshold ?? '未知')} 次告警` : '告警关闭';
  const failed = ['down','stale'].includes(r.state) && r.lastStatus === 'down';
  return (failed ? `<span class="cell-warn">${esc(r.lastError || '失败原因未知')}</span>` : '')
    + `<span class="sub">${failed ? '连续失败 ' + esc(r.consecutiveFailures ?? '未知') + ' 次 · ' : ''}${alert}</span>`;
}

function rule(r) {
  const http = r.probeType === 'http';
  const condition = http ? `HTTP ${esc(r.expectedStatus || '200')} · ${r.expectedContent ? '包含「' + esc(r.expectedContent) + '」' : '不校验正文'}` : 'TCP 连接';
  return `${condition}<span class="sub">每 ${esc(r.intervalSeconds)} 秒 · 超时 ${esc(r.timeoutSeconds)} 秒${r.slowMilliseconds != null ? ' · 慢于 ' + esc(r.slowMilliseconds) + ' ms' : ''}</span>`;
}

function render(view, st) {
  const rows = st.rows.filter(r => !st.filter || st.filter === r.state);
  const cols = [
    { l: '探测 / 关联客户端', render: r => `<b>${esc(r.name)}</b><span class="sub">${esc(r.clientName || (r.clientId ? '客户端名称未知' : '未关联客户端'))}</span>` },
    { l: '当前状态 / 耗时', render: sample },
    { l: '目标 / 判定规则', render: r => `<span class="mono">${esc(r.probeType === 'http' ? r.target : r.target + ':' + r.port)}</span><div>${rule(r)}</div>` },
    { l: '最近探测', render: r => r.lastProbedAt && Number.isFinite(Date.parse(r.lastProbedAt))
      ? `${fmtDT(r.lastProbedAt)}<span class="sub">${r.enabled ? '最近一次' : '停用前'} · ${esc(relText(r.lastProbedAt))}</span>` : '无有效时间' },
    { l: '失败原因 / 告警规则', render: evidence }
  ];
  if (can('system.manage')) cols.push({ l: '操作', render: r => `<div class="duty-actions">
    <button class="small" data-focus="edit-${esc(r.id)}" data-edit="${esc(r.id)}">编辑</button>
    <button class="small danger" data-focus="del-${esc(r.id)}" data-del="${esc(r.id)}">删除</button></div>` });
  repaint(view, () => {
    $('#epSummary').innerHTML = `<b>全部 ${st.rows.length}</b>` + Object.entries(states).map(([key,[label]]) =>
      `<button class="small" data-state="${key}" aria-pressed="${st.filter === key}">${label} ${st.rows.filter(r => r.state === key).length}</button>`).join('');
    for (const btn of view.querySelectorAll('[data-state]')) btn.dataset.focus = 'state-' + btn.dataset.state;
    $('#epList').innerHTML = `<div class="duty-results" data-results tabindex="-1">显示 ${rows.length} / ${st.rows.length} 条 · 探测仅反映目标可用性，备份结果请查运行记录。
      <span title="超过两次间隔加超时，最短 60 秒。仅作界面提醒。">过旧判定 ⓘ</span></div>`
      + tableHtml(cols, rows, { rowKey: r => r.id, empty: emptyState('first', {
        glyph: '◎', title: st.rows.length ? '当前状态没有匹配的探测' : '尚未配置探测',
        sub: st.rows.length ? '再次点击选中的状态即可查看全部' : '配置 TCP 端口或 HTTP 页面后，可在这里核对可用性。'
      }) });
  });
}

export async function vEndpoints() {
  const st = App.state.endpoints ??= { filter: '' };
  const view = mountDuty('endpoints', '业务系统探测', `
    <section class="duty-head"><div class="duty-title"><h1>业务探测</h1></div>
      <div class="duty-tools"><button data-refresh>刷新</button>
      ${can('system.manage') ? '<button class="primary" id="ep_new">＋ 新建探测</button>' : ''}</div>
      <div class="duty-tools" id="epSummary"></div>
    </section>
    <div id="epList" class="watch-table">${loading()}</div>`);
  if (!view) return;
  view.addEventListener('click', e => {
    const btn = e.target.closest('button');
    if (!btn) return;
    const { state, edit, del } = btn.dataset;
    if (state) { st.filter = st.filter === state ? '' : state; render(view, st); }
    if (!can('system.manage')) return;
    if (btn.id === 'ep_new') openForm(null);
    if (edit || del) {
      const row = st.rows.find(r => r.id === (edit || del));
      if (row) edit ? openForm(row) : remove(row);
    }
  });
  LOADERS.endpoints = () => view.refresh();
  await pollDuty(view, POLL_MS, async current => {
    try {
      const rows = await api('/api/v1/admin/monitored-endpoints');
      if (!current()) return;
      st.rows = rows.map(r => ({ ...r, state: classify(r) }));
      render(view, st);
    } catch (e) {
      if (!current()) return;
      st.rows = [];
      $('#epSummary').replaceChildren();
      $('#epList').innerHTML = `<div class="duty-empty" role="alert">探测列表${failure(e)}，请刷新重试</div>`;
    }
  });
}

// 客户端只在编辑时读取。列表失败、没有权限或关联已不在列表时保留原 ID。
async function loadClients(ov, row) {
  const select = ov.querySelector('#ep_client'), note = ov.querySelector('#epNote');
  if (!can('clients.read')) { note.textContent = '无权限读取客户端列表，保留现有关联。'; return; }
  const clients = [];
  try {
    for (let page = 1; ov.isConnected; page++) {
      const data = await api(`/api/v1/admin/clients?page=${page}&pageSize=200`);
      if (!ov.isConnected) return;
      clients.push(...data.items);
      if (clients.length >= data.totalCount) break;
      if (!data.items.length) throw new Error('客户端范围不完整');
    }
    for (const c of clients) if (row.clientId !== c.id)
      select.add(new Option(c.displayName || c.hostname, c.id));
    select.disabled = false;
    note.textContent = '用于归属告警，探测由服务端发起。';
  } catch (e) { note.textContent = `客户端列表${failure(e)}，保留现有关联。`; }
}

async function remove(row) {
  if (!row) return;
  if (!await confirmModal(`删除探测「${row.name}」？删除后它的告警也会一并消掉。`)) return;
  try {
    await api(`/api/v1/admin/monitored-endpoints/${row.id}`, { method: 'DELETE' });
    toast('探测已删除', 'ok');
    await LOADERS.endpoints();
  } catch (e) { errToast(e); }
}

function openForm(row) {
  const v = row || {};
  const isHttp = (v.probeType || 'tcp') === 'http';


  const ov = openModal(row ? `编辑探测 · ${row.name}` : '新建探测', `
    <div class="frow"><label for="ep_name">名称</label>
      <input id="ep_name" value="${esc(v.name || '')}" placeholder="例如：瑞来U8 加密服务">
      <div class="hint">告警标题会用它，取个一看就知道是哪台机器哪个服务的名字。</div></div>

    <div class="form-grid">
      <div class="frow"><label for="ep_type">类型</label>
        <select id="ep_type">
          <option value="tcp" ${isHttp ? '' : 'selected'}>TCP 端口</option>
          <option value="http" ${isHttp ? 'selected' : ''}>HTTP 页面</option>
        </select></div>
      <div class="frow"><label for="ep_client">关联客户端（可不选）</label>
        <select id="ep_client" disabled><option value="">不关联</option>
          ${v.clientId ? `<option selected value="${esc(v.clientId)}">${esc(v.clientName || v.clientId)}</option>` : ''}
        </select>
        <div class="hint" id="epNote">正在读取客户端…</div></div>
    </div>

    <div class="frow"><label for="ep_target">地址</label>
      <input id="ep_target" class="mono" value="${esc(v.target || '')}"
        placeholder="TCP 填 IP，如 172.16.11.141；HTTP 填完整 URL，如 http://172.16.11.175:8088/seeyon/index.jsp"></div>

    <div class="form-grid">
      <div class="frow" id="ep_portRow"><label for="ep_port">端口</label>
        <input id="ep_port" type="number" min="1" max="65535" value="${esc(v.port ?? '')}"></div>
      <div class="frow"><label for="ep_slow">慢于（毫秒，可留空）</label>
        <input id="ep_slow" type="number" min="1" value="${esc(v.slowMilliseconds ?? '')}" placeholder="不判">
        <div class="hint">超过阈值判异常。TCP 计连接时间，HTTP 计响应时间。</div></div>
    </div>

    <div id="ep_httpRows">
      <div class="frow"><label for="ep_status">期望状态码</label>
        <input id="ep_status" value="${esc(v.expectedStatus || '')}" placeholder="200">
        <div class="hint">留空按 200 算。登录页常会 302，可以填 <span class="mono">200,302</span>。</div></div>
      <div class="frow"><label for="ep_content">期望包含文本</label>
        <input id="ep_content" value="${esc(v.expectedContent || '')}" placeholder="例如登录页上某个只有正常时才出现的字段名">
        <div class="hint">用试探预览选择正常页面独有的文字，留空只校验状态码。</div></div>
    </div>

    <div class="form-grid">
      <div class="frow"><label for="ep_interval">探测间隔（秒）</label>
        <input id="ep_interval" type="number" min="10" max="86400" value="${esc(v.intervalSeconds ?? 60)}">
        <div class="hint">打登录页这类会建 session、写日志的地址，建议放到 300 秒以上。</div></div>
      <div class="frow"><label for="ep_timeout">超时（秒）</label>
        <input id="ep_timeout" type="number" min="1" max="120" value="${esc(v.timeoutSeconds ?? 10)}"></div>
      <div class="frow"><label for="ep_threshold">连续失败几次才告警</label>
        <input id="ep_threshold" type="number" min="1" max="100" value="${esc(v.failureThreshold ?? 3)}">
        <div class="hint">达到阈值且开启告警时生效。</div></div>
    </div>

    <div class="frow inline"><label><input type="checkbox" id="ep_enabled" ${v.enabled === false ? '' : 'checked'}> 启用这条探测</label></div>
    <div class="frow inline"><label><input type="checkbox" id="ep_alert" ${v.alertOnFailure === false ? '' : 'checked'}> 失败时产生告警</label></div>

    <div class="frow inline"><button class="small" id="ep_try">立即试一次</button>
      <span class="tip">使用当前填写的规则，不保存，不更新最近探测</span></div>
    <div id="ep_tryResult"></div>`, { okText: row ? '保存' : '创建', wide: true, persistent: true });

  loadClients(ov, v);
  const invalidate = () => {
    ov.probe = null;
    ov.querySelector('#ep_tryResult').replaceChildren();
    ov.querySelector('#ep_try').disabled = false;
  };
  ov.addEventListener('input', invalidate);
  ov.addEventListener('change', invalidate);
  const syncType = () => {
    const http = $('#ep_type').value === 'http';
    $('#ep_portRow').hidden = http;
    $('#ep_httpRows').hidden = !http;
  };
  $('#ep_type').addEventListener('change', syncType);
  syncType();

  $('#ep_try').addEventListener('click', () => tryProbe(ov));
  ov.querySelector('[data-ok]').addEventListener('click', () => save(row, ov));
}

function collect() {
  const http = $('#ep_type').value === 'http';
  return {
    name: $('#ep_name').value.trim(),
    clientId: $('#ep_client').value || null,
    probeType: http ? 'http' : 'tcp',
    target: $('#ep_target').value.trim(),
    port: http ? null : (Number($('#ep_port').value) || null),
    expectedStatus: http ? ($('#ep_status').value.trim() || null) : null,
    expectedContent: http ? ($('#ep_content').value.trim() || null) : null,
    slowMilliseconds: Number($('#ep_slow').value) || null,
    intervalSeconds: Number($('#ep_interval').value) || 60,
    timeoutSeconds: Number($('#ep_timeout').value) || 10,
    failureThreshold: Number($('#ep_threshold').value) || 3,
    enabled: $('#ep_enabled').checked,
    alertOnFailure: $('#ep_alert').checked
  };
}

async function tryProbe(ov) {
  const version = ov.probe = Symbol();
  const current = () => ov.isConnected && ov.probe === version;
  const btn = $('#ep_try');
  const box = $('#ep_tryResult');
  btn.disabled = true;
  box.innerHTML = skeleton(2);
  try {
    const r = await api('/api/v1/admin/monitored-endpoints/try', { method: 'POST', body: collect() });
    if (!current()) return;
    const head = r.success
      ? `<span class="status status--ok pill">试探通过 · 仅本次</span>`
      : `<span class="status status--err pill">试探未通过</span> <span class="cell-warn">${esc(r.error || '')}</span>`;
    box.innerHTML = `<div class="card" style="margin-top:8px">
      <div>${head} <span class="sub">${r.latencyMs == null ? '耗时未知' : '耗时 ' + esc(r.latencyMs) + ' ms'}${r.statusCode ? `，状态码 ${esc(r.statusCode)}` : ''}</span></div>
      ${r.bodyPreview ? `<div class="hint" style="margin-top:8px">响应开头（照着它挑「期望包含文本」）：</div>
        <pre class="mono" style="white-space:pre-wrap;word-break:break-all;max-height:220px;overflow:auto">${esc(r.bodyPreview)}</pre>` : ''}
    </div>`;
  } catch (e) {
    if (!current()) return;
    box.innerHTML = `<div class="empty" style="margin-top:8px">试探失败：${esc(e.message)}</div>`;
  } finally {
    if (current()) {
      btn.disabled = false;
      box.scrollIntoView({block:'nearest'});
    }
  }
}

async function save(row, ov) {
  const btn = ov.querySelector('[data-ok]');
  btn.disabled = true;
  try {
    const body = collect();
    if (row) await api(`/api/v1/admin/monitored-endpoints/${row.id}`, { method: 'PUT', body });
    else await api('/api/v1/admin/monitored-endpoints', { method: 'POST', body });
    closeModal(ov);
    toast(row ? '探测已保存' : '探测已创建', 'ok');
    await LOADERS.endpoints();
  } catch (e) {
    errToast(e);
    btn.disabled = false;
  }
}
