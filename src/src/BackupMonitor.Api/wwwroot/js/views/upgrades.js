/* 客户端升级：先看在途目标，按需展开下发。 */
import { api } from '../api.js';
import { App } from '../state.js';
import { $, esc, L, tableHtml, toast, clientLabel, absTime, openDrawer, openModal, closeModal,
  searchPickerHtml, initSearchPicker } from '../ui.js';
import { can, isCurrent, mountDuty, pollDuty, position, repaint, resume, failure } from '../duty.js';
import { mapLimited } from './schedule-scope.js';
import { batch, rollout, totals, clientInfo, communication, versions, targetPanel } from './upgrade-evidence.js';
import { loading } from '../app.js';

const path = '/api/v1/admin/agent-upgrades';
const restricted = c => ['disabled', 'revoked'].includes(c.status) || !!c.unavailable;

export async function vUpgrades() {
  const state = App.state.upgrades ??= {};
  const view = mountDuty('upgrades', '客户端升级', can('clients.manage') ? `
    <header class="duty-head"><div><h1>客户端升级</h1>
      <p>按批次核对目标。服务端完成后，仍需对照 Agent 和升级执行器版本。</p></div>
      <div class="duty-tools"><button data-refresh>刷新</button>
        ${can('clients.read') ? '<button class="primary" id="ug_new" aria-expanded="false" aria-controls="ug_form">下发升级</button>'
          : '无权限选择客户端'}</div></header>
    <section class="card" id="ug_form" hidden></section>
    <div class="duty-results" id="ug_history"><b>最近的升级下发</b>最多 20 条 · 选择批次核对目标</div>
    <div class="watch-table" id="ug_list" data-results tabindex="-1">${loading()}</div>
    <div class="upgrade-record watch-table" id="ug_focus"></div>`
    : '<div class="duty-empty">无权限管理客户端升级</div>', state);
  if (!view || !can('clients.manage')) return;
  const list = $('#ug_list'), focus = $('#ug_focus');
  let rows = [], panel, selected;
  if ($('#ug_new')) bindForm(view);

  function select(id) {
    if (id !== selected) {
      panel?.dispose();
      selected = id;
      focus.replaceChildren();
      panel = id ? targetPanel(focus, id) : null;
    }
    for (const button of list.querySelectorAll('[data-ug-select]')) {
      const active = button.dataset.ugSelect === id;
      button.setAttribute('aria-pressed', active);
      button.closest('tr').setAttribute('aria-current', active);
    }
    return panel?.refresh(!focus.childElementCount);
  }

  list.onclick = e => {
    const button = e.target.closest('button');
    if (!button) return;
    const { ugSelect, ugDetail, ugCancel } = button.dataset;
    const row = rows.find(r => r.id === (ugSelect || ugDetail || ugCancel));
    if (!row) return;
    if (ugSelect) {
      select(row.id);
      focus.scrollIntoView({ block: 'nearest' });
    }
    if (ugDetail) showDetail(view, row);
    if (ugCancel) stop(view, row);
  };

  await pollDuty(view, 30000, async current => {
    try {
      const data = await api(path + '?limit=20');
      if (!current()) return;
      if (!Array.isArray(data)) throw new Error();
      rows = data;
      // 长列表先展示选中批次的目标，避免将复核区挤到二十条记录之后。
      const heading = $('#ug_history');
      if (rows.length > 5 && focus.previousElementSibling === list) heading.before(focus);
      if (rows.length <= 5 && focus.nextElementSibling === heading) list.after(focus);
      repaint(view, () => {
        list.innerHTML = tableHtml([
          { l: '目标版本 / 备注', render: r => `<b>${esc(r.targetVersion || '未知')}</b><span class="sub">${esc(r.note)}</span>` },
          { l: '批次状态', render: rollout },
          { l: '服务端统计', render: totals },
          { l: '分批计划', render: r => `${batch(r.currentBatch)}<span class="sub mono">${esc(r.batchPlan)}</span>` },
          { l: '发起人 / 时间', render: r => `${esc(r.createdByName || '未知')}<span class="sub">${absTime(r.createdAt)}</span>` },
          { l: '操作', render: r => `<button class="small" data-focus="select-${esc(r.id)}" data-ug-select="${esc(r.id)}">核对目标</button>
            <button class="small" data-focus="detail-${esc(r.id)}" data-ug-detail="${esc(r.id)}">详情</button>
            ${['running','pending'].includes(r.status)
              ? `<button class="small" data-focus="stop-${esc(r.id)}" data-ug-cancel="${esc(r.id)}" ${view.stopping === r.id ? 'disabled' : ''}>停止后续批次</button>` : ''}` }
        ], rows, { rowKey: r => r.id, empty: '<div class="duty-empty">还没有下发过升级</div>' });
      });
      await select(rows.some(r => r.id === selected) ? selected : rows[0]?.id);
    } catch (e) {
      if (!current()) return;
      select(null);
      list.innerHTML = `<div role="alert" class="duty-empty">升级记录${failure(e)}，请刷新重试</div>`;
    }
  });
}

function showDetail(view, row) {
  const pos = position(view);
  openDrawer({
    title: '升级下发 · ' + (row.targetVersion || '目标未知'), wide: true,
    bodyHtml: `<div class="upgrade-record watch-table">${loading()}</div>`,
    onClose() {
      view.detail?.dispose();
      view.detail = null;
      if (isCurrent(view)) resume(view, pos);
    }
  });
  const drawer = [...document.querySelectorAll('.drawer')].at(-1);
  const detail = targetPanel(drawer.querySelector('.upgrade-record'), row.id, true);
  view.detail = { ...detail, drawer };
  detail.refresh();
}

function confirmation(title, html, okText, confirm, wide = false) {
  const ov = openModal(title, html, { wide, okText });
  ov.querySelector('[data-close]').textContent = '取消';
  const ok = ov.querySelector('[data-ok]');
  ok.onclick = () => {
    if (!ov.isConnected || ok.disabled) return;
    ok.disabled = true;
    closeModal(ov);
    confirm();
  };
  return ov;
}

function stop(view, r) {
  if (view.stopping) return;
  confirmation('停止后续批次', `<div class="upgrade-record">
    <b>目标 ${esc(r.targetVersion)} · ${batch(r.currentBatch)}</b> · ${absTime(r.createdAt)}
    <p>${esc(r.note)} ${totals(r)}</p>
    <div class="notice warning">只取消尚未下发的目标，已经发出的指令无法撤回。请继续核对在途对象。</div></div>`,
  '确认停止', async () => {
    view.stopping = r.id;
    try {
      await api(`${path}/${r.id}/cancel`, { method: 'POST' });
      if (isCurrent(view)) toast('已停止后续批次，已发指令仍需核对', 'ok');
    } catch (e) {
      if (isCurrent(view)) toast('停止结果未确认，请刷新核对批次状态', 'err');
    } finally {
      view.stopping = null;
      view.refresh();
    }
  });
}

function bindForm(view) {
  const form = $('#ug_form'), toggle = $('#ug_new');
  toggle.onclick = () => {
    form.hidden = !form.hidden;
    toggle.setAttribute('aria-expanded', !form.hidden);
    toggle.textContent = form.hidden ? '下发升级' : '收起表单';
    if (!form.childElementCount) setupForm(view, form);
    if (!form.hidden) form.querySelector('input').focus();
  };
}

function setupForm(view, form) {
  form.innerHTML = `<div class="duty-title"><h3>分批下发</h3><span class="tip" id="ug_pkg">正在读取随附包…</span></div>
    <div class="upgrade-fields"><div>
      <div class="frow"><label>选择客户端</label>${searchPickerHtml('ug-clients', { multi: true, placeholder: '输入主机名或显示名搜索，可多选' })}</div>
      <div class="hint">按选择顺序分批。确认前重新读取客户端状态，禁用和注销的客户端不能下发。</div></div>
    <form>
      <div class="form-grid">
        <div class="frow"><label for="ug_ver">目标版本 *</label><input id="ug_ver" required maxlength="32" placeholder="如 1.2.0"></div>
        <div class="frow"><label for="ug_batch">分批计划</label><input id="ug_batch" class="mono" maxlength="64" placeholder="1,5,0"></div></div>
      <div class="hint">留空按 1,5,0。先 1 台，再 5 台，0 表示剩余全部。每批通过后才继续。</div>
      <div class="frow"><label for="ug_url">升级包 URL *</label><input id="ug_url" required maxlength="2048" class="mono" placeholder="https://backup.example.com/downloads/BackupMonitor.Agent.zip">
        <div class="hint">host:port 必须与客户端连接地址完全一致，主机名和 IP 不可互换。若报 UPGRADE_PACKAGE_URL_FORBIDDEN，请核对地址。</div></div>
      <div class="frow"><label for="ug_sha">升级包 SHA-256 *</label><input id="ug_sha" required class="mono" pattern="[0-9a-fA-F]{64}" title="64 位十六进制"></div>
      <div class="frow"><label for="ug_note">备注</label><input id="ug_note" maxlength="500"></div>
      <button type="submit" class="primary" id="ug_btn">核对并下发</button>
    </form></div><div id="ug_result" class="watch-table" role="status"></div>`;
  const input = form.querySelector('.picker-input'), list = form.querySelector('.picker-list');
  // 在搜索防抖期间也不可选中上一关键字的结果。
  input.oninput = () => { list.textContent = '正在搜索…'; };
  const picker = initSearchPicker(form, 'ug-clients', {
    multi: true, search: async keyword => {
      const qs = new URLSearchParams({ page: 1, pageSize: 20 });
      if (keyword) qs.set('keyword', keyword);
      const d = await api('/api/v1/admin/clients?' + qs);
      if (keyword !== input.value.trim()) return { items: [] };
      return { total: d.totalCount, items: d.items.map(c => ({
        v: c.id, raw: c, t: clientLabel(c), sub: `${L.client_status[c.status] || '未知'} · ${c.agentVersion || '版本未知'}`
      })) };
    }
  });
  fillPackage(view);
  form.querySelector('form').onsubmit = e => {
    e.preventDefault();
    if (view.sending) return;
    const selected = picker.selected();
    if (!selected.length) return toast('请至少选择一台客户端', 'err');
    const payload = {
      targetVersion: $('#ug_ver').value.trim(), packageUrl: $('#ug_url').value.trim(),
      packageSha256: $('#ug_sha').value.trim(), batchPlan: $('#ug_batch').value.trim() || null,
      note: $('#ug_note').value.trim() || null
    };
    if (!payload.targetVersion || !/^https?:\/\/[^/\s]+/i.test(payload.packageUrl)) return toast('请填写目标版本和 HTTP(S) 升级包地址', 'err');
    if (payload.batchPlan && !/^\d+(\s*,\s*\d+)*$/.test(payload.batchPlan)) return toast('分批计划请填写逗号分隔的数字', 'err');
    review(view, selected, payload);
  };
}

async function fillPackage(view) {
  const fields = ['ug_ver','ug_url','ug_sha'].map(id => $('#' + id));
  let edited = false;
  for (const el of fields) el.addEventListener('input', () => { edited = true; }, { once: true });
  try {
    const p = await api(path + '/package');
    if (!isCurrent(view)) return;
    const values = [p.version, p.packageUrl, p.packageSha256];
    if (!edited) fields.forEach((el, i) => { el.value = values[i] || ''; });
    $('#ug_pkg').textContent = edited ? '已保留手动输入，请逐项核对版本、地址与哈希。'
      : p.unavailable || (values.every(Boolean) ? '已填入服务端随附包，请核对版本与地址。' : '随附包信息不全，请手工补齐。');
  } catch {
    if (isCurrent(view)) $('#ug_pkg').textContent = '读取随附包失败，请手工填写。';
  }
}

async function review(view, selected, payload) {
  const ov = confirmation('核对升级范围', '正在核对客户端…', '确认下发', () => dispatch(view, payload, selected.length), true);
  const ok = ov.querySelector('[data-ok]');
  ok.disabled = true;
  const rows = await mapLimited(selected, async item => {
    if (!ov.isConnected) return;
    const c = await clientInfo(item.id);
    return { c, item };
  });
  if (!ov.isConnected || !isCurrent(view)) return;
  payload.clientIds = rows.filter(({ c }) => !restricted(c)).map(({ item }) => item.id);
  const ready = payload.clientIds.length;
  const plan = payload.batchPlan || '1,5,0';
  const normalized = plan.split(',').map(Number).filter(n => n <= 2147483647)
    .slice(0, 10).map(n => Math.min(n, 10000)).join(',') || '1,5,0';
  ov.querySelector('.mbody').innerHTML = `<div class="upgrade-record watch-table">
    <h3>选中 ${rows.length} 台 · 拟下发 ${ready} 台 · 排除 ${rows.length - ready} 台</h3>
    <div class="notice">目标 ${esc(payload.targetVersion)} · 分批 ${normalized}
      ${normalized !== plan.replace(/\s/g,'') ? '（已按服务端规则调整）' : ''}<br>${esc(payload.packageUrl)}
      <br>SHA-256 ${esc(payload.packageSha256)}</div>
    ${tableHtml([
      { l: '客户端', render: ({ c, item }) => {
        const source = c.unavailable ? item : c;
        return `<b>${esc(source.displayName || source.hostname || item.id)}</b><span class="sub">${esc(source.hostname)}</span>`;
      } },
      { l: '最后通信', render: ({ c }) => communication(c) },
      { l: '当前 Agent / 执行器', render: ({ c }) => versions(c, payload.targetVersion) },
      { l: '本次范围', render: ({ c }) => restricted(c) ? '<span class="text-error">排除 · 状态受限或无法核实</span>'
        : c.status !== 'online' ? '纳入 · 执行时间待确认' : ['working','uploading'].includes(c.runtimeState) ? '纳入 · 正忙，请复核' : '纳入' }
    ], rows)}
    <div class="notice warning">${ready ? '仅提交纳入对象。已发指令无法撤回，离线不表示失败。' : '没有可下发的客户端，请调整选择。'}</div></div>`;
  ok.disabled = !ready;
}

async function dispatch(view, payload, selectedCount) {
  if (!isCurrent(view) || view.sending) return;
  view.sending = true;
  const result = $('#ug_result'), button = $('#ug_btn');
  button.disabled = true;
  result.textContent = '正在提交下发请求…';
  try {
    const d = await api(path, { method: 'POST', body: payload });
    if (!isCurrent(view)) return;
    result.innerHTML = `<div class="duty-results"><b>目标 ${esc(payload.targetVersion)} · 已提交 ${payload.clientIds.length} 台，排除 ${selectedCount - payload.clientIds.length} 台 · 首批已发 ${esc(d.dispatched ?? '未知')} 台</b>
      下发失败或被拒 ${esc(d.failed ?? '未知')} 台 · 待版本回报，后续批次请查看升级记录</div>`
      + tableHtml([
        { l: '客户端', render: r => esc(r.hostname || r.clientId) },
        { l: '指令状态', render: r => r.success ? '指令已发' : '<span class="text-error">下发失败</span>' },
        { l: '指令 ID', k: 'commandId' },
        { l: '原因', render: r => esc([r.errorCode, r.errorMessage].filter(Boolean).join(' ') || '—') }
      ], d.items);
  } catch (e) {
    if (isCurrent(view)) result.textContent = e.status === 403 ? '无权限下发' : '下发结果未确认，请先核对升级记录再重试。';
  } finally {
    view.sending = false;
    button.disabled = false;
    if (isCurrent(view) && !button.closest('[hidden]') && document.activeElement === document.body)
      button.focus({ preventScroll: true });
    view.refresh();
  }
}
