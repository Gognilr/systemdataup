import { api } from '../api.js';
import { $, esc, openModal, closeModal, L } from '../ui.js';
import { can } from '../duty.js';

// 同一页内，只有最后一次打开对象的请求可以创建窗口。
export function opening() {
  const view = $('#view'), hash = location.hash, token = Symbol();
  view.opening = token;
  const overlay = $('#overlay'), drawer = $('.drawer.open');
  return () => view.isConnected && view.opening === token && location.hash === hash
    && overlay === $('#overlay') && drawer === $('.drawer.open');
}

export async function mapLimited(items, fn) {
  let i = 0;
  const result = [];
  async function worker() {
    while (i < items.length) {
      const index = i++;
      result[index] = await fn(items[index]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, items.length) }, worker));
  return result;
}

export const readTask = id => api('/api/v1/admin/backup-tasks/' + id, { signal: AbortSignal.timeout(15000) });

function skipReason(task, action, client) {
  if (action === '暂停') return task.taskMode === 'paused' ? '已暂停' : '';
  if (action === '恢复') return task.taskMode !== 'paused' ? '未暂停' : '';
  if (['disabled','revoked','pending_approval'].includes(client?.status)) return '客户端不可用';
  if (action === '单项') return ''; // 单项走 DispatchPrecheck，不走执行队列的 SkipReason。
  if (!task.enabled) return '任务停用';
  return { paused: '任务暂停', monitor_only: '仅监控' }[task.taskMode] || '';
}

export async function confirmScope(title, tasks, action, current, note = '') {
  const clients = new Map();
  if (can('clients.read') && !['暂停','恢复'].includes(action)) {
    await mapLimited([...new Set(tasks.map(t => t.clientId))], async id => {
      const client = await api('/api/v1/admin/clients/' + id, { signal: AbortSignal.timeout(10000) }).catch(() => null);
      if (client?.id === id) clients.set(id, client);
    });
  }
  if (!current()) return null;
  const eligible = [];
  const rows = tasks.map(t => {
    const client = clients.get(t.clientId);
    const reason = skipReason(t, action, client);
    if (!reason) eligible.push(t.id);
    const busy = { uploading: ' · 上传中', working: ' · 指令处理中' }[client?.runtimeState] || '';
    const state = clients.size || !['暂停','恢复'].includes(action)
      ? ' · ' + (L.client_status[client?.status] || '客户端状态未知') + busy : '';
    return `<div class="row"><div class="k">${reason ? '跳过 · ' + reason : '符合'}</div><div class="v">
      <b>${esc(t.name)}</b> · ${esc(t.clientDisplayName || t.clientHostname)}${esc(state)}
      · ${esc(L.task_mode[t.taskMode] || t.taskMode)}${t.enabled ? '' : ' · 停用'}
      <span class="sub mono">${esc(t.sourcePath)}</span></div></div>`;
  }).join('');
  return new Promise(resolve => {
    const ov = openModal(title, `<b>已选 ${tasks.length} · 预计符合 ${eligible.length} · 跳过 ${tasks.length - eligible.length}</b>
      <p class="hint">${esc(note)} 最终以服务端校验为准。</p><div class="kv">${rows}</div>`,
    { wide: true, okText: eligible.length ? '确认' : '' });
    ov.querySelector('[data-close]').textContent = '取消';
    ov.addEventListener('bm:dismiss', () => resolve(null));
    ov.querySelector('[data-ok]')?.addEventListener('click', () => {
      resolve(eligible);
      closeModal(ov);
    }, { once: true });
  });
}
