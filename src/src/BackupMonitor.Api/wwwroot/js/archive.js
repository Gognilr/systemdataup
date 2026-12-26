/* 备份集和恢复请求共用的只读展示规则。未知值不能落成 0。 */
import { api } from './api.js';
import { esc, fmtDT, fmtBytes } from './ui.js';
import { failure } from './duty.js';

export const read = path => api('/api/v1/admin/' + path, { signal: AbortSignal.timeout(15000) });
export const count = n => Number.isSafeInteger(n) && n >= 0;
export const bytes = n => count(n) ? fmtBytes(n) : '未知';
export const dated = v => typeof v === 'string' && Number.isFinite(Date.parse(v));
export const date = v => dated(v) ? fmtDT(v) : '未知';
export const stamp = v => dated(v) ? `<time title="${date(v)}">${date(v).slice(new Date(v).getFullYear() === new Date().getFullYear() ? 5 : 0, 16)}</time>` : '未知';
export const field = (label, value) => `<div><dt>${label}</dt><dd>${value}</dd></div>`;
export const badge = (tone, text) => `<span class="status status--${tone} pill">${esc(text)}</span>`;
export const options = labels => Object.entries(labels).map(([value, label]) =>
  `<option value="${value}">${label}</option>`).join('');

export function checkPage(data, key = 'id') {
  if (!Array.isArray(data?.items) || !count(data.totalCount) || data.items.length > data.totalCount ||
    data.items.some(r => !r?.[key]) || new Set(data.items.map(r => r[key])).size !== data.items.length) {
    throw Error('列表数据不完整');
  }
  return data;
}

export function unavailable(title, e, last) {
  const reason = e?.status === 403 ? '无权限' : `加载失败，${failure(e)}`;
  return `<div class="duty-empty" role="alert">${title}${reason}${last && e?.status !== 403
    ? `。上次读取于 ${fmtDT(last)}，旧数据已撤下` : ''} <button data-retry data-focus="retry">重试</button></div>`;
}

// 只说明页面上次成功读取的时间，不替代业务时间、校验时间或链接期限。
export function markRead(root) {
  const slot = root.querySelector('[data-read]');
  const last = new Date();
  root.lastRead = last;
  clearTimeout(root.ageTimer);
  if (!slot) return;
  slot.textContent = '读取于 ' + fmtDT(last).slice(11);
  slot.classList.remove('cell-warn');
  root.ageTimer = setTimeout(() => {
    if (slot.isConnected && root.lastRead === last) {
      slot.textContent = '数据可能过旧 · ' + fmtDT(last) + ' 读取，请刷新';
      slot.classList.add('cell-warn');
    }
  }, 60000);
}

// 两处根据同一个恢复请求判断阶段，不从文件规模或下载字节数推断完成。
export const names = { requested: '已申请', verifying: '准备中', ready: '准备就绪', downloading: '下载中',
  completed: '交付完成', failed: '准备失败', expired: '请求已过期' };
export const issued = r => dated(r.downloadExpiresAt);
export const expired = r => issued(r) && Date.parse(r.downloadExpiresAt) <= Date.now();

export function stage(r) {
  if (r.status === 'ready' && expired(r)) return badge('wait', '链接已过期');
  if (r.status === 'ready' && issued(r)) return badge('busy', '已签发');
  if (r.status === 'ready' && r.downloadExpiresAt == null) return badge('busy', '待签发');
  const tone = { requested: 'wait', verifying: 'busy', downloading: 'busy', completed: 'ok', failed: 'err', expired: 'off' };
  return badge(tone[r.status] || 'mut', names[r.status] || '状态未知');
}
