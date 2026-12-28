/* 只读审计：列表以服务端发生时间倒序为准，抽屉只按审计记录 ID 定位。 */
import { api } from '../api.js';
import { App, ACTIONS, LOADERS } from '../state.js';
import { $, esc, fmtDT, tableHtml, pagerHtml, openDrawer } from '../ui.js';
import { loading } from '../app.js';
import { can, mountDuty, isCurrent, failure, position, resume, repaint } from '../duty.js';

const endpoint = '/api/v1/admin/audit-logs?';
const mask = '[已遮蔽]';
const sensitive = /password|passwd|passphrase|secret|token|credential|authorization|cookie|webhook|privatekey|apikey|accesskey|connectionstring|口令|密码|密钥|令牌/i;
const text = value => esc(value == null || value === '' ? '未知' : value);

const actions = new Map(Object.entries({
  'auth.login': '登录', 'auth.change_password': '修改口令', 'client.updated': '更新客户端',
  'client.approve': '审批客户端', 'client.disable': '禁用客户端', 'client.enable': '启用客户端',
  'agent.registration': '登记客户端', 'registration_token.create': '创建注册令牌', 'registration_token.revoke': '撤销注册令牌',
  'restore.create': '申请恢复', 'restore.download': '下载恢复文件', 'agent.upgrade_dispatch': '下发升级',
  'agent.upgrade_cancel': '停止升级批次', 'notification.update_settings': '修改通知设置'
}));

function actionLabel(value) {
  const name = actions.get(value);
  return name ? `<b>${name}</b><span class="sub mono">${text(value)}</span>` : `<span class="mono">${text(value)}</span>`;
}

function concise(id) {
  return id?.length > 24 ? `${text(id.slice(0, 8))}…${text(id.slice(-10))}` : text(id);
}

// 只处理审计展示数据。未知结构的原文不直接输出，也不把原始快照留在全局状态。
function safeText(value) {
  if (typeof value !== 'string') return value;
  if (/(?:password|passwd|pwd|secret|token|authorization|cookie|webhook|api[_-]?key|密码|密钥|口令|令牌)["']?\s*[:=]|bearer\s+|-----BEGIN .*KEY/i.test(value)) return mask;
  return value.replace(/https?:\/\/\S+/gi, '[地址已遮蔽]');
}

function snapshot(raw) {
  if (raw == null || raw === '') return '未记录';
  try {
    const value = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return JSON.stringify(value, (key, val) => {
      const field = key.replace(/[^a-z0-9\u4e00-\u9fff]/gi, '');
      if (sensitive.test(field) || /^(pwd|key|pin|otp|signature)$/i.test(field)) return mask;
      return safeText(val);
    }, 2);
  } catch { return '无法解析变更内容，原文已遮蔽'; }
}

function displayRow(r) {
  return { id: r.id, occurredAt: r.occurredAt, userId: r.userId, usernameSnapshot: safeText(r.usernameSnapshot),
    action: safeText(r.action), resourceType: safeText(r.resourceType), resourceId: r.resourceId,
    requestId: safeText(r.requestId), clientIp: safeText(r.clientIp), result: r.result,
    errorCode: safeText(r.errorCode), errorMessage: safeText(r.errorMessage),
    beforeData: snapshot(r.beforeData), afterData: snapshot(r.afterData) };
}

function outcome(result) {
  if (result === 'success') return '<span class="status status--ok">成功</span>';
  if (result === 'failure') return '<span class="status status--err pill">失败</span>';
  return '<span class="status status--mut">未知</span>';
}

function time(value) {
  return Number.isFinite(Date.parse(value)) ? fmtDT(value) : '未知';
}

const initial = { action: '', result: '', from: '', to: '' };
export async function vAudit() {
  const st = App.state.audit ??= { ...initial, page: 1, pageSize: 20, totalCount: 0 };
  const view = mountDuty('audit', '审计日志', can('audit.read') ? `
    <header class="duty-head"><div class="duty-title"><h1>操作记录</h1><span class="tip">只读 · 按发生时间倒序</span></div>
      <button data-refresh>刷新</button>
      <form class="audit-query">
        <label>动作<input type="search" id="f_action" placeholder="如 restore 或 restore.create" value="${esc(st.action)}"></label>
        <label>结果<select id="f_result"><option value="">全部结果</option><option value="success">成功</option><option value="failure">失败</option></select></label>
        <label>开始日期<input id="f_from" type="date" value="${esc(st.from)}"></label>
        <label>结束日期<input id="f_to" type="date" value="${esc(st.to)}"></label>
        <button type="submit" class="primary">查询</button><button type="button" id="audit_reset">清除筛选</button>
      </form><span class="tip">日期按本地时区 ${esc(Intl.DateTimeFormat().resolvedOptions().timeZone)}，含起止两天。动作可匹配下级操作。</span>
      <div id="audit_error" role="alert" class="text-error"></div></header>
    <div id="audit_lookup" role="status"></div>
    <div id="vwrap" class="watch-table" data-preserve-action-focus>${loading()}</div>`
    : '<div class="duty-empty">无权限查看审计日志</div>');
  if (!view || !can('audit.read')) return;
  const form = view.querySelector('form.audit-query'), wrap = $('#vwrap'), alert = $('#audit_error');
  $('#f_result').value = st.result;
  const apply = () => {
    const from = $('#f_from').value, to = $('#f_to').value;
    if (from && to && from > to) { alert.textContent = '开始日期不能晚于结束日期'; return; }
    alert.textContent = '';
    Object.assign(st, { action: $('#f_action').value.trim(), result: $('#f_result').value, from, to, page: 1 });
    load();
  };
  form.onsubmit = e => { e.preventDefault(); apply(); };
  $('#f_result').onchange = apply;
  $('#audit_reset').onclick = () => {
    for (const field of Object.keys(initial)) $('#f_' + field).value = '';
    apply();
  };
  async function load() {
    if (!isCurrent(view)) return;
    const seq = view.query = Symbol();
    const current = () => isCurrent(view) && view.query === seq;
    const q = new URLSearchParams({ page: st.page, pageSize: st.pageSize, sortDescending: true });
    if (st.action) q.set('action', st.action);
    if (st.result) q.set('result', st.result);
    if (st.from) q.set('from', new Date(st.from + 'T00:00:00').toISOString());
    if (st.to) q.set('to', new Date(st.to + 'T23:59:59.999').toISOString());
    $('#audit_lookup').replaceChildren();
    if (view.params !== q.toString()) {
      if (wrap.contains(document.activeElement)) view.returnTo = position(view);
      wrap.innerHTML = loading();
      view.rows = [];
    }
    view.params = q.toString();
    wrap.setAttribute('aria-busy', 'true');
    try {
      const data = await api(endpoint + q);
      if (!current()) return;
      if (!Array.isArray(data?.items) || !Number.isInteger(data.totalCount)) throw Error();
      st.totalCount = data.totalCount;
      const pages = Math.max(1, Math.ceil(st.totalCount / st.pageSize));
      if (st.page > pages) { st.page = pages; return load(); }
      view.rows = data.items.map(displayRow);
      const filtered = Object.keys(initial).some(k => st[k]);
      repaint(view, () => {
        wrap.innerHTML = `<div class="duty-results" data-results tabindex="-1">${filtered ? '筛选结果' : '全部记录'} · 本页失败 ${view.rows.filter(r=>r.result==='failure').length}
          ${pagerHtml('audit', st)}</div>`
          + tableHtml([
            { l: '发生时间', render: r => time(r.occurredAt) },
            { l: '操作人 / 来源 IP', render: r => `<b>${text(r.usernameSnapshot)}</b><span class="sub">${text(r.clientIp)}</span>` },
            { l: '动作', render: r => actionLabel(r.action) },
            { l: '对象 / 标识', render: r => `${text(r.resourceType)}<span class="sub mono">${concise(r.resourceId)}</span>` },
            { l: '结果 / 错误码', render: r => outcome(r.result) + (r.errorCode ? `<span class="sub">${text(r.errorCode)}</span>` : '') },
            { l: '请求 ID', render: r => `<span class="mono">${concise(r.requestId)}</span>` },
            { l: '操作', render: r => r.id ? `<button class="small" data-ui-action="act" data-view="audit" data-action="detail" data-id="${esc(r.id)}">详情</button>` : '无标识' }
          ], view.rows, { rowKey: r => r.id, empty: `<div class="duty-empty">${filtered ? '没有匹配当前筛选条件的记录，请调整条件或清除筛选' : '暂无审计记录'}</div>` });
      });
    } catch (e) {
      if (!current()) return;
      view.rows = [];
      wrap.innerHTML = `<div class="duty-empty" role="alert">审计日志${failure(e)}，请刷新重试</div>`;
    } finally {
      if (current()) wrap.removeAttribute('aria-busy');
    }
  }
  LOADERS.audit = load;
  view.querySelector('[data-refresh]').onclick = load;
  await load();
}

export async function openAuditDrawer(id, viaNav = false) {
  const view = $('#view');
  if (view?.dataset.duty !== 'audit' || !isCurrent(view) || !can('audit.read')) return;
  const hash = '#/audit/' + id;
  if (viaNav && location.hash !== hash) return;
  const item = view.rows?.find(r => r.id === id);
  if (item) return show(view, item);
  if (!viaNav || !view.rows) return;

  // 列表接口没有按审计 ID 查询的参数。直接链接按页精确匹配，不使用 resourceId 代替。
  const lookup = $('#audit_lookup'), seq = view.query;
  const current = () => isCurrent(view) && view.query === seq && location.hash === hash && !view.detail;
  async function find(page) {
    lookup.textContent = '正在定位审计记录…';
    try {
      const data = await api(endpoint + new URLSearchParams({ page, pageSize: 200, sortDescending: true }));
      if (!current()) return;
      const match = data.items.find(r => r.id === id);
      if (match) {
        lookup.replaceChildren();
        show(view, displayRow(match));
      } else if (page * 200 < data.totalCount) {
        lookup.innerHTML = `本组未找到该记录 <button class="small">继续查找下一组</button>`;
        lookup.querySelector('button').onclick = () => find(page + 1);
      } else lookup.textContent = '未找到对应的审计记录';
    } catch (e) { if (current()) lookup.textContent = '定位记录' + failure(e); }
  }
  await find(1);
}

function show(view, r) {
  $('#audit_lookup').replaceChildren();
  const button = [...view.querySelectorAll('[data-action=detail]')].find(el => el.dataset.id === r.id);
  const pos = position(view, button || document.activeElement);
  const fields = [['审计 ID', r.id], ['发生时间', time(r.occurredAt)], ['操作人', r.usernameSnapshot],
    ['用户 ID', r.userId], ['来源 IP', r.clientIp], ['请求 ID', r.requestId],
    ['对象类型', r.resourceType], ['对象 ID', r.resourceId], ['错误码', r.errorCode || (r.result === 'success' ? '未记录' : '未知')],
    ['失败原因', r.errorMessage || (r.result === 'success' ? '未记录' : '未知')]];
  history.replaceState(null, '', '#/audit/' + r.id);
  openDrawer({
    title: '审计详情', wide: true,
    bodyHtml: `<section class="audit-record">
      <div class="duty-title">${outcome(r.result)}<div>${actionLabel(r.action)}</div></div>
      <dl>${fields.map(([k,v])=>`<dt>${k}</dt><dd>${text(v)}</dd>`).join('')}</dl>
      <h3>变更前</h3><pre class="json">${esc(r.beforeData)}</pre>
      <h3>变更后</h3><pre class="json">${esc(r.afterData)}</pre>
    </section>`,
    onClose: () => {
      view.detail = null;
      if (location.hash !== '#/audit/' + r.id) return;
      history.replaceState(null, '', '#/audit');
      if (isCurrent(view)) resume(view, pos);
    }
  });
  view.detail = { drawer: [...document.querySelectorAll('.drawer')].at(-1) };
}
ACTIONS['audit:detail'] = id => openAuditDrawer(id);
