import { api } from '../api.js';
import { App, ACTIONS, LOADERS } from '../state.js';
import { $, esc, fmtDT, toast, openModal, closeModal, tableHtml } from '../ui.js';
import { loading } from '../app.js';
import { can, isCurrent, mountDuty, pollDuty, repaint, failure } from '../duty.js';

const endpoint = '/api/v1/admin/registration-tokens';
const group = r => r.clientGroupName || (r.clientGroupId ? '分组名称未知 · ' + r.clientGroupId : '未指定分组');
const hasCounts = r => Number.isInteger(r.usedCount) && r.usedCount >= 0 && Number.isInteger(r.maxUses) && r.maxUses > 0;
const date = v => Number.isFinite(Date.parse(v)) ? fmtDT(v) : '未知';
const term = r => r.expiresAt === null ? '不设期限' : date(r.expiresAt);

// 服务端 expired 也可能是用尽次数。默认列表只过滤数据库状态，仍需核对实际期限。
function stage(r) {
  if (r.status === 'revoked') return ['off', '已撤销'];
  if (hasCounts(r) && r.usedCount >= r.maxUses) return ['off', '次数用尽'];
  if (Date.parse(r.expiresAt) <= Date.now()) return ['off', '已过期'];
  if (r.status === 'expired') return ['off', '已失效'];
  if (r.status !== 'active' || !hasCounts(r) || (r.expiresAt !== null && !Number.isFinite(Date.parse(r.expiresAt))))
    return ['wait', '状态未知'];
  return ['ok', r.usedCount ? '已使用 · 仍可用' : '可用'];
}

function counts(r) {
  const remaining = hasCounts(r) ? Math.max(0, r.maxUses - r.usedCount) : '未知';
  const extra = stage(r)[0] === 'ok' ? `<span class="sub">剩余 ${remaining} 次</span>` : '';
  return `${esc(r.usedCount ?? '未知')} / ${esc(r.maxUses ?? '未知')}${extra}`;
}

export async function vRegistrationTokens() {
  const st = App.state.registrationTokens ??= { includeInactive: false };
  const manage = can('clients.manage'), read = can('clients.read');
  const view = mountDuty('registration-tokens', '客户端注册令牌', `
    <header class="duty-head">
      <div class="duty-title"><h1>客户端注册令牌</h1><span class="tip">${manage ? '高级部署' : '只读'}</span></div>
      <div class="duty-tools">
        ${read ? `<label><input type="checkbox" id="rt_inactive" ${st.includeInactive ? 'checked' : ''}> 包含已撤销和失效</label>
          <button data-refresh>刷新</button>` : ''}
        ${manage ? '<button class="primary" id="rt_create">创建注册令牌</button>' : ''}</div>
      <p>每次登记消耗一次额度，次数用尽、到期或撤销后均不可再用。明文只在创建后显示一次。</p>
    </header>
    <div class="watch-table" id="rt_wrap" data-preserve-action-focus>
      ${read ? loading() : '<div class="duty-empty">无权限读取注册令牌</div>'}</div>`, st);
  if (!view) return;
  if (manage) $('#rt_create').onclick = () => createToken(view);
  if (!read) return;
  const wrap = $('#rt_wrap');
  $('#rt_inactive').onchange = e => {
    st.includeInactive = e.target.checked;
    view.rows = [];
    wrap.innerHTML = loading();
    view.refresh();
  };
  LOADERS.registrationTokens = () => view.refresh();
  await pollDuty(view, 30000, async current => {
    try {
      const rows = await api(endpoint + '?includeInactive=' + st.includeInactive);
      if (!current()) return;
      if (!Array.isArray(rows)) throw Error();
      view.rows = rows;
      repaint(view, () => {
        const available = rows.filter(r => stage(r)[0] === 'ok').length;
        wrap.innerHTML = `<div class="duty-results" data-results tabindex="-1">当前列表 ${rows.length} 条 · 可用 ${available} 条
          <span>有效期按本地时间 ${esc(Intl.DateTimeFormat().resolvedOptions().timeZone)} 显示，登记以服务端核验为准。</span></div>`
          + tableHtml([
            { l: '名称 / 令牌 ID', render: r => `<b>${esc(r.name || '未知')}</b><span class="mono sub">${esc(r.id)}</span>` },
            { l: '登记分组', render: r => esc(group(r)) },
            { l: '状态', render: r => {
              const [kind, label] = stage(r);
              const note = kind === 'off' && r.status === 'active' ? '<span class="sub">服务端仍列为活动</span>' : '';
              return `<span class="status status--${kind}">${label}</span>${note}`;
            } },
            { l: '已用 / 上限', render: counts },
            { l: '有效期至', render: term },
            { l: '创建时间', render: r => date(r.createdAt) },
            ...(manage ? [{ l: '操作', render: r => r.status === 'active' && r.id
              ? `<button class="small danger" data-ui-action="act" data-view="registration-tokens" data-action="revoke"
                  data-id="${esc(r.id)}" ${view.revoking === r.id ? 'disabled' : ''}>撤销</button>` : '—' }] : [])
          ], rows, { rowKey: r => r.id, empty: `<div class="duty-empty">${st.includeInactive ? '暂无注册令牌' : '当前没有记录，可勾选包含已撤销和失效'}</div>` });
      });
    } catch (e) {
      if (!current()) return;
      view.rows = [];
      wrap.innerHTML = `<div role="alert" class="duty-empty">注册令牌${failure(e)}，请刷新重试</div>`;
    }
  });
}

// 路由切换或重新登录时，同步清除附在 body 上的当前弹框。
function tokenModal(title, body, okText) {
  const ov = openModal(title, body, { okText, persistent: true });
  const dismiss = () => closeModal(ov);
  window.addEventListener('hashchange', dismiss, { once: true });
  window.addEventListener('pagehide', dismiss, { once: true });
  ov.addEventListener('bm:dismiss', () => {
    window.removeEventListener('hashchange', dismiss);
    window.removeEventListener('pagehide', dismiss);
  }, { once: true });
  return ov;
}

async function createToken(view) {
  if (!can('clients.manage') || view.creating) return;
  const ov = tokenModal('创建客户端注册令牌', `
    <div class="notice">明文仅展示一次。请在窗口关闭前交给负责安装的人员。</div>
    <div class="frow"><label for="rt_name">令牌名称 *</label>
      <input id="rt_name" name="name" maxlength="128" placeholder="例如：总部新增设备" required></div>
    <div class="form-grid">
      <div class="frow"><label for="rt_uses">最大使用次数 *</label>
        <input id="rt_uses" name="maxUses" type="number" min="1" max="10000" required value="1"></div>
      <div class="frow"><label for="rt_group">登记分组</label>
        <select id="rt_group" name="clientGroupId"><option value="">未指定分组</option></select></div></div>
    <div id="rt_group_hint" class="hint"></div>
    <div class="frow"><label for="rt_end">过期时间（本地时间）</label>
      <input id="rt_end" type="datetime-local" name="expiresAt"><div class="hint">留空不设期限，次数用尽后仍会失效。</div></div>
    <div role="alert" class="text-error"></div>`, '创建并显示令牌');
  ov.querySelector('[data-close]').textContent = '取消';
  const ok = ov.querySelector('[data-ok]'), groupSelect = $('#rt_group');
  const problem = (message, el) => {
    ov.querySelector('[role=alert]').textContent = message;
    el?.focus();
  };
  ok.onclick = async () => {
    if (view.creating || !ov.isConnected) return;
    const name = $('#rt_name').value.trim(), maxUses = Number($('#rt_uses').value), end = $('#rt_end');
    if (!name) return problem('请输入令牌名称', $('#rt_name'));
    if (!Number.isInteger(maxUses) || maxUses < 1 || maxUses > 10000)
      return problem('最大使用次数为 1 至 10000 的整数', $('#rt_uses'));
    if (end.validity.badInput || (end.value && !(Date.parse(end.value) > Date.now())))
      return problem('过期时间必须晚于当前时间', end);
    const body = { name, maxUses, expiresAt: end.value ? new Date(end.value).toISOString() : null };
    if (groupSelect.value) body.clientGroupId = groupSelect.value;
    view.creating = true;
    ok.disabled = true;
    ok.textContent = '正在创建…';
    ov.querySelectorAll('input,select').forEach(el => { el.disabled = true; });
    problem('关闭窗口不会取消已提交的请求。');
    try {
      const result = await api(endpoint, { method: 'POST', body });
      if (!isCurrent(view)) return;
      if (!ov.isConnected) {
        toast('创建请求已返回，展示窗口已关闭。请核对列表，必要时撤销后重建。', 'info');
      } else if (result?.token && result.registrationToken) {
        showOnce(result);
      } else {
        closeModal(ov);
        toast('未获得完整创建结果，请核对列表后再操作。', 'err');
      }
    } catch (e) {
      if (ov.isConnected) problem(e.status === 403 ? '无权限创建' : '创建结果未确认，请核对列表与输入后再试。');
    } finally {
      view.creating = false;
      ok.disabled = false;
      ok.textContent = '创建并显示令牌';
      ov.querySelectorAll('input,select').forEach(el => { el.disabled = false; });
      if (isCurrent(view)) view.refresh?.();
    }
  };
  if (!can('clients.read')) {
    $('#rt_group_hint').textContent = '无权限读取分组，仅可使用未指定分组。';
    return;
  }
  try {
    const groups = await api('/api/v1/admin/clients/groups');
    if (!ov.isConnected) return;
    for (const g of groups) groupSelect.add(new Option(g.name, g.id));
  } catch {
    if (ov.isConnected) $('#rt_group_hint').textContent = '分组暂不可用，当前未指定分组。';
  }
}

function showOnce({ token, registrationToken: r }) {
  const ov = tokenModal('注册令牌已创建', `<div class="token-issued">
    <h3>${esc(r.name)}</h3><p>${esc(group(r))} · 最多 ${esc(r.maxUses)} 次 · ${term(r)}</p>
    <div class="notice warning">仅本次显示，关闭后无法再次查看。请先复制并妥善交付。</div>
    <div class="frow"><label for="rt_plain">注册令牌</label><textarea id="rt_plain" class="mono" readonly></textarea></div>
    <div role="alert" class="text-error"></div>
      <div class="frow"><label>客户端安装程序</label><a href="/downloads/BackupMonitor.Agent.Setup.exe" download>下载 BackupMonitor.Agent.Setup.exe</a></div>
      <div class="frow"><label>高级部署</label><a href="/downloads/BackupMonitor.Agent.zip" download>下载 ZIP / PowerShell 脚本包</a></div>
      <div class="frow"><label>系统要求</label><p class="hint">Windows Server 2016 及以上可直接安装。Server 2012 / 2012 R2 需先打系统补丁 KB2999226（走 Windows Update 全量更新即可）并安装 <a href="/downloads/VC_redist.x64.exe" download>VC++ 2015-2022 运行库</a>，否则安装程序无法启动。装不上时先在目标机上双击 <a href="/downloads/check-prereq.cmd" download>check-prereq.cmd</a> 自检。</p></div>
    </div>`, '复制令牌并关闭');
  const field = ov.querySelector('#rt_plain'), copy = ov.querySelector('[data-ok]');
  field.value = token;
  let copied = false;
  ov.addEventListener('bm:dismiss', () => {
    field.value = '';
    if (!copied && location.hash === '#/registration-tokens') toast('展示已关闭，无法再次查看明文。', 'info');
  }, { once: true });
  copy.onclick = async () => {
    if (!ov.isConnected || copy.disabled) return;
    copy.disabled = true;
    try {
      await navigator.clipboard.writeText(field.value);
      if (!ov.isConnected) return;
      copied = true;
      closeModal(ov);
      toast('令牌已复制，展示已关闭', 'ok');
    } catch {
      if (!ov.isConnected) return;
      ov.querySelector('[role=alert]').textContent = '未能写入剪贴板，请手动复制后再关闭。';
      copy.disabled = false;
      field.focus();
      field.select();
    }
  };
}

ACTIONS['registration-tokens:revoke'] = async id => {
  const view = $('#view');
  if (view?.dataset.duty !== 'registration-tokens' || !isCurrent(view) || !can('clients.manage') || view.revoking) return;
  const r = view.rows?.find(x => x.id === id && x.status === 'active');
  if (!r) return;
  const ov = tokenModal('撤销注册令牌', `<div class="token-issued">
    <h3>${esc(r.name)}</h3><p class="mono">${esc(id)}</p>
    <p>${esc(group(r))} · 已用 ${esc(r.usedCount ?? '未知')} / ${esc(r.maxUses ?? '未知')} 次</p>
    <div class="notice warning">撤销后不能再使用此令牌登记客户端。已登记的客户端不受影响。</div>
    <div class="text-error" role="alert"></div></div>`, '确认撤销');
  ov.querySelector('[data-close]').textContent = '取消';
  const ok = ov.querySelector('[data-ok]');
  ok.onclick = async () => {
    if (!ov.isConnected || view.revoking) return;
    if (!view.rows?.some(x => x.id === id && x.status === 'active')) {
      ov.querySelector('[role=alert]').textContent = '记录已变化，请关闭后重新核对。';
      return;
    }
    view.revoking = id;
    ok.disabled = true;
    ok.textContent = '正在撤销…';
    try {
      await api(`${endpoint}/${id}/revoke`, { method: 'POST', body: { reason: '管理员手动撤销' } });
      if (isCurrent(view)) {
        closeModal(ov);
        toast('注册令牌已撤销', 'ok');
      }
    } catch {
      if (ov.isConnected) ov.querySelector('[role=alert]').textContent = '撤销未确认，请核对令牌状态。';
    } finally {
      view.revoking = null;
      ok.disabled = false;
      ok.textContent = '确认撤销';
      view.refresh();
    }
  };
};
