/* 恢复请求只记录下载前校验和服务端交付。不推断审批或目标机验证。 */
import { api } from '../api.js';
import { App, ACTIONS, LOADERS } from '../state.js';
import { $, esc, pagerHtml, emptyState, toast, confirmModal, openModal, openDrawer, closeDrawer } from '../ui.js';
import { loading } from '../app.js';
import { can, isCurrent, mountDuty, pollDuty, position, resume, repaint } from '../duty.js';
import { read, count, bytes, dated, date, stamp, names, stage, issued, expired, field, options, checkPage, unavailable, markRead } from '../archive.js';

const pending = r => ['requested', 'verifying', 'downloading'].includes(r.status);
const identifier = r => esc(r.backupSetCode || r.backupSetId || '版本未知');
const safeText = value => esc(String(value || '').replace(/(?:https?:\/\/[^\s/]+)?\/api\/v1\/downloads\/\S+/gi, '［下载地址已隐藏］'));

function delivery(r) {
  if (r.status === 'completed') return '服务端已交付';
  if (r.status === 'downloading') return '已开始下载';
  if (r.downloadedBytes > 0 || r.clientIp) return '有下载记录，交付未核实';
  if (issued(r)) return '无领取证据';
  return '无交付记录';
}

function next(r) {
  switch (r.status) {
    case 'requested': return '等待服务端处理';
    case 'verifying': return '等待下载前校验';
    case 'failed': return can('backups.read') ? '核对源文件，或改选版本' : '请联系备份管理员核对文件';
    case 'ready': return expired(r) ? '核对状态后换发链接' : issued(r) ? '与接收人核对领取情况' : '核对版本后签发链接';
    case 'downloading': return '等待服务端交付记录';
    case 'completed': return '请在目标机验证恢复结果';
    case 'expired': return '如仍需下载，请重新申请';
    default: return '刷新核实请求状态';
  }
}

function validity(r, full = false) {
  if (!issued(r)) return r.downloadExpiresAt == null ? '无签发记录' : '有效期未知';
  if (r.status === 'completed') return '已结束 · 原期限 ' + (full ? date : stamp)(r.downloadExpiresAt);
  return (expired(r) ? '已过期 · ' : '有效至 ') + (full ? date : stamp)(r.downloadExpiresAt);
}

function buttons(r, drawer = false) {
  const button = (act, label, cls = '') =>
    `<button class="small ${cls}" data-ui-action="act" data-view="restores" data-action="${act}" data-id="${esc(r.id)}">${label}</button>`;
  const actions = drawer ? [] : [button('detail', '详情')];
  if (r.status === 'ready' && can('backups.download'))
    actions.push(button('token', issued(r) ? '重新签发' : '签发链接', issued(r) ? '' : 'primary'));
  if (drawer || pending(r)) actions.push(button('refresh', '刷新'));
  return `<div class="duty-actions">${actions.join('')}</div>`;
}

function restoreTable(rows) {
  return `<div class="monitor-table"><table class="archive-table" aria-label="恢复请求">
    <thead><tr><th>备份集 / 客户端</th><th>用途 / 申请人</th><th>当前阶段</th>
    <th>下载前校验 / 链接</th><th>交付证据</th><th>操作</th></tr></thead>
    <tbody>${rows.map(r => `<tr data-row-key="${esc(r.id)}">
      <td><b class="mono">${identifier(r)}</b><span class="sub">${esc(r.clientHostname || '客户端未知')}</span></td>
      <td>${safeText(r.purpose) || '用途未知'}<span class="sub">${esc(r.requestedByName || '申请人未知')} · ${stamp(r.requestedAt)}</span></td>
      <td>${stage(r)}<span class="sub">${next(r)}</span>${r.errorMessage ? `<span class="archive-error">${safeText(r.errorMessage)}</span>` : ''}</td>
      <td>${dated(r.verifiedAt) ? '通过 ' + stamp(r.verifiedAt) : r.status === 'failed' ? '校验失败' : '无通过时间'}<span class="sub">${validity(r)}</span></td>
      <td>${delivery(r)}<span class="sub">累计 ${bytes(r.downloadedBytes)}</span></td>
      <td>${buttons(r)}</td></tr>`).join('')}</tbody>
    </table></div>`;
}

export async function vRestores() {
  const st = App.state.restores ??= { page: 1, pageSize: 20, status: '', totalCount: 0 };
  const view = mountDuty('restores', '恢复请求', `
    <section class="duty-head">
      <div class="duty-title"><h1>恢复请求</h1><span>交付完成仅表示服务端已发出文件，目标机恢复需另行验证。</span></div>
      <div class="duty-tools"><span data-read></span>${can('backups.read') ? '<a href="#/backups">选择备份集</a>' : ''}<button data-refresh>刷新</button></div>
    </section>
    <div class="duty-tools archive-nav">
      <select id="f_status" aria-label="恢复请求状态"><option value="">全部状态</option>${options(names)}</select>
      <button class="primary" data-ui-action="loader" data-loader="restores">查询</button>
      <span>按申请时间倒序 · 准备就绪包含待签发和已签发请求</span>
    </div>
    <div id="vwrap">${loading()}</div>`);
  if (!view) return;
  view.dataset.preserveActionFocus = '';
  const wrap = $('#vwrap'), select = $('#f_status');
  select.value = st.status;
  select.onchange = () => { st.status = select.value; st.page = 1; view.refresh(); };
  view.addEventListener('click', e => {
    if (e.target.closest('[data-retry]')) view.refresh();
    if (e.target.closest('[data-clearfilter]')) select.value = '';
  });
  LOADERS.restores = () => view.refresh();
  return pollDuty(view, () => view.rows?.some(pending) || pending(view.detail?.data || {}) ? 5000 : 30000, async current => {
    const q = new URLSearchParams({ page: st.page, pageSize: st.pageSize });
    if (st.status) q.set('status', st.status);
    let html;
    try {
      const d = checkPage(await read('restore-requests?' + q));
      if (!current()) return;
      st.totalCount = d.totalCount;
      view.rows = d.items;
      const empty = d.totalCount ? '<div class="duty-empty">本页已无记录，请返回上一页</div>' :
        st.status ? emptyState('filter', { key: 'restores', title: '没有匹配的恢复请求' })
          : emptyState('first', { title: '暂无恢复请求', sub: '可从备份集发起整套恢复申请' });
      html = `<div class="duty-results" data-results tabindex="-1">${st.status ? names[st.status] : '全部请求'}${pagerHtml('restores', st)}</div>`
        + (d.items.length ? restoreTable(d.items) : empty);
      markRead(view);
    } catch (e) {
      if (!current()) return;
      view.rows = [];
      html = unavailable('恢复请求', e, view.lastRead);
    }
    if (view.rendered !== html) {
      view.rendered = html;
      repaint(view, () => { wrap.innerHTML = html; });
    }
  });
}

function detailHtml(d) {
  const source = can('backups.read') && d.backupSetId
    ? `<a data-source href="#/backups/${esc(d.backupSetId)}">查看备份集 ${identifier(d)} →</a>` : identifier(d);
  const check = d.status === 'failed' ? '校验失败' : dated(d.verifiedAt) ? '通过 · ' + date(d.verifiedAt)
    : d.status === 'verifying' ? '校验中' : '无校验通过记录';
  const queue = d.status === 'verifying' && count(d.verificationQueueLength) ? field('校验队列', d.verificationQueueLength + ' 个等待项') : '';
  return `<section class="archive-stage">
    <div class="duty-title">${stage(d)}<strong>${next(d)}</strong></div>
    ${d.errorMessage ? `<p class="archive-error">${safeText(d.errorMessage)}</p>` : ''}
    <div class="duty-tools">${source}<span>${esc(d.clientHostname || '客户端未知')}</span></div>
  </section>
  <h3>申请信息</h3><dl class="archive-facts">
    ${field('申请人', esc(d.requestedByName || '未知') + ' · ' + date(d.requestedAt))}
    ${field('恢复用途', safeText(d.purpose) || '未知')}
    ${field('请求编号', `<span class="mono">${esc(d.id)}</span>`)}
  </dl>
  <h3>准备与交付</h3><dl class="archive-facts">
    ${field('下载前校验', check)}${queue}
    ${field('下载链接', validity(d, true))}
    ${field('领取与交付', delivery(d) + (d.status === 'completed' ? ' · ' + date(d.completedAt) : ''))}
    ${field('累计下载', bytes(d.downloadedBytes) + ' · 重复下载会累计')}
    ${field('下载端 IP', esc(d.clientIp || '无记录'))}
    ${field('目标机恢复', '<strong>无验证结果</strong> · 请在目标机核对数据与业务运行情况。')}
  </dl>${buttons(d, true)}`;
}

export async function openRestoreDrawer(id, viaNav = false) {
  const view = $('#view'), hash = '#/restores/' + id;
  if (!isCurrent(view) || view.dataset.duty !== 'restores' || view.detail || (viaNav && location.hash !== hash)) return;
  const trigger = view.querySelector(`[data-action="detail"][data-id="${CSS.escape(id)}"]`);
  const pos = position(view, trigger);
  if (!viaNav) history.pushState({ restoreDrawer: id }, '', hash);
  App.state.restores.returnTo = pos;
  const layout = view.closest('.layout');
  openDrawer({
    title: '恢复请求详情', wide: true, bodyHtml: loading(),
    onClose() {
      layout.inert = false;
      view.detail = null;
      if (!isCurrent(view)) return;
      resume(view, pos);
      if (location.hash !== hash) return;
      if (history.state?.restoreDrawer === id) history.back();
      else history.replaceState(null, '', '#/restores');
    }
  });
  layout.inert = true;
  const drawer = [...document.querySelectorAll('.drawer')].at(-1);
  drawer.dataset.preserveActionFocus = '';
  drawer.setAttribute('aria-label', '恢复请求详情');
  drawer.classList.add('archive-drawer');
  drawer.addEventListener('keydown', e => {
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); closeDrawer(); }
  });
  const body = drawer.querySelector('.dbody');
  let seq = 0;
  const detail = { drawer, refresh: async () => {
    const ticket = ++seq;
    const current = () => isCurrent(view) && view.detail === detail && seq === ticket && location.hash === hash;
    let html;
    try {
      const d = await read('restore-requests/' + encodeURIComponent(id));
      if (!current()) return;
      if (d?.id !== id) throw Error();
      detail.data = d;
      html = detailHtml(d);
      detail.lastRead = new Date();
    } catch (e) {
      if (!current()) return;
      detail.data = null;
      html = unavailable('恢复请求详情', e, detail.lastRead);
    }
    if (detail.html === html) return;
    detail.html = html;
    const focused = body.contains(document.activeElement), where = position(drawer), top = body.scrollTop;
    body.innerHTML = html;
    body.scrollTop = top;
    if (focused) resume(drawer, where);
  } };
  view.detail = detail;
  drawer.addEventListener('click', e => {
    if (e.target.closest('[data-retry]')) detail.refresh();
    if (e.target.closest('[data-source]') && detail.data)
      App.state.backupContext = { id: detail.data.backupSetId, request: id };
  });
  await detail.refresh();
}

ACTIONS['restores:detail'] = id => openRestoreDrawer(id);
ACTIONS['restores:refresh'] = () => LOADERS.restores();


async function copyLinks(value) {
  try {
    await navigator.clipboard.writeText(value);
    toast('链接已复制，请仅交给指定接收人', 'ok');
  } catch {
    // 旧版 HTTP 控制台没有 Clipboard API。只在用户点击复制时写入剪贴板。
    const copy = e => { e.preventDefault(); e.clipboardData.setData('text/plain', value); };
    document.addEventListener('copy', copy, { once: true });
    try {
      if (!document.execCommand('copy')) throw Error();
      toast('链接已复制，请仅交给指定接收人', 'ok');
    } catch { toast('复制失败，请使用允许剪贴板访问的浏览器', 'err'); }
    finally { document.removeEventListener('copy', copy); }
  }
}

// 不导航至带令牌的 URL。优先流式写入用户选定的文件，避免整包常驻内存。
async function download(url, name) {
  try {
    const handle = await window.showSaveFilePicker?.({ suggestedName: name });
    const res = await fetch(url, { cache: 'no-store', referrerPolicy: 'no-referrer', redirect: 'error' });
    if (!res.ok || !res.body) throw Error();
    if (handle) {
      await res.body.pipeTo(await handle.createWritable());
    } else {
      const link = document.createElement('a');
      link.download = name;
      link.href = URL.createObjectURL(await res.blob());
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 60000);
    }
  } catch (e) {
    if (e.name !== 'AbortError') toast('下载未完成，请核对链接有效期、版本状态与保存位置', 'err');
  }
}

function showLinks(d, request) {
  const url = location.origin + d.downloadUrl;
  const ov = openModal('下载链接已签发 · ' + request.backupSetCode, `
    <p>有效至 <strong>${date(d.expiresAt)}</strong>。仅在本窗口提供，关闭后需要重新签发。请妥善保管复制的链接。</p>
    <div class="archive-links"><section data-zip>
      <h4>整包 ZIP</h4>
      <p>中断后需从头下载。<span data-recommend></span></p>
      <div class="duty-tools"><button data-save>下载 ZIP</button><button data-copy>复制 ZIP 链接</button></div>
    </section><section data-files>正在读取文件清单…</section></div>`, { wide: true, persistent: true });
  const area = ov.querySelector('[data-files]'), zip = ov.querySelector('[data-zip]');
  if (!window.showSaveFilePicker) {
    zip.querySelector('p').append(' 当前浏览器需缓存整个文件再保存，大文件建议复制链接到下载工具。');
  }
  zip.querySelector('[data-copy]').onclick = () => copyLinks(url);
  zip.querySelector('[data-save]').onclick = () => download(url, request.backupSetCode + '.zip');
  if (!can('backups.read')) {
    area.textContent = '无权限查看逐文件清单，仍可使用整包链接。';
    return;
  }
  read('backups/' + encodeURIComponent(request.backupSetId) + '/files').then(files => {
    if (!ov.isConnected) return;
    if (!Array.isArray(files)) throw Error();
    if (!files.length) { area.textContent = '无文件记录。'; return; }
    const total = files.every(f => count(f.sizeBytes)) ? files.reduce((n, f) => n + f.sizeBytes, 0) : null;
    const large = total >= 2 * 1024 ** 3;
    if (large || files.length >= 50) {
      zip.querySelector('[data-recommend]').textContent = '该版本较大，建议逐文件下载。';
      zip.before(area);
    }
    const fileUrl = f => url + '?path=' + encodeURIComponent(f.relativePath);
    area.innerHTML = `<h4>逐文件下载 · ${files.length} 个文件 · ${bytes(total)}</h4>
      <p>单文件支持断点续传，可复制链接交给下载工具。</p>
      <button data-all>复制全部链接（一行一个）</button>
      <div class="dl-list">${files.map(f => `<div class="dl-row">
        <span class="dl-name mono">${esc(f.relativePath)}</span>
        <span class="dl-size">${bytes(f.sizeBytes)}</span>
        <button class="small" data-save>下载</button><button class="small" data-copy>复制</button></div>`).join('')}</div>`;
    area.querySelector('[data-all]').onclick = () => copyLinks(files.map(fileUrl).join('\n'));
    area.querySelectorAll('.dl-row').forEach((row, i) => {
      const f = files[i];
      row.querySelector('[data-copy]').onclick = () => copyLinks(fileUrl(f));
      row.querySelector('[data-save]').onclick = () => download(fileUrl(f), f.fileName || f.relativePath.split('/').pop());
    });
  }).catch(() => { area.textContent = '清单读取失败，仍可使用整包链接。'; });
}

// 待办也从这里进入。确认前重新核对请求，不能根据旧列表直接换发。
ACTIONS['restores:token'] = async id => {
  const view = $('#view'), owner = view?.detail;
  if (!can('backups.download') || !isCurrent(view)) return;
  const trigger = document.activeElement;
  const current = () => isCurrent(view) && view.detail === owner &&
    (!owner || owner.data?.id === id) && (owner || view.dataset.duty !== 'restores' || view.rows?.some(r => r.id === id));
  let d;
  try { d = await read('restore-requests/' + encodeURIComponent(id)); }
  catch (e) {
    if (current()) toast(e.status === 403 ? '无权限查看恢复请求' : '请求状态读取失败，请刷新后再试', 'err');
    return;
  }
  if (!current() || $('#overlay') || (trigger.isConnected && document.activeElement !== trigger)) return;
  if (d?.id !== id || d.status !== 'ready') {
    toast('请求状态已变，请重新核对', 'err');
    if (view.dataset.duty === 'restores') view.refresh();
    return;
  }
  const message = `${d.backupSetCode || d.backupSetId} · ${date(d.requestedAt)} 申请。${issued(d) ? '重新签发' : '签发'}下载链接？新链接签发后，旧链接立即失效。关闭后无法再次查看。`;
  if (!await confirmModal(message) || !current()) return;
  try {
    // 确认期间可能有人已领取或换发。同一请求的旧确认不能替代这次变化的确认。
    const latest = await read('restore-requests/' + encodeURIComponent(id));
    if (!current() || $('#overlay')) return;
    if (latest?.id !== id || latest.status !== 'ready' || latest.downloadExpiresAt !== d.downloadExpiresAt) {
      toast('请求状态或链接期限已变化，请重新核对后签发', 'err');
      return;
    }
    const result = await api(`/api/v1/admin/restore-requests/${id}/download-token`, { method: 'POST' });
    if (!current() || $('#overlay')) return;
    if (result?.restoreRequestId !== id || !/^\/api\/v1\/downloads\/[\w-]+$/.test(result.downloadUrl)) throw Error();
    showLinks(result, d);
  } catch (e) {
    if (current()) toast(e.status === 403 ? '无权限签发' : '未取得新链接，请先刷新核实签发状态', 'err');
  } finally {
    if (current() && view.dataset.duty === 'restores') view.refresh();
  }
};
