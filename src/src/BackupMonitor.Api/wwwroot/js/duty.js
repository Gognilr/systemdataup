import { App } from './state.js';
import { $, closeModal, closeDrawer, drawerOpen } from './ui.js';
import { shell, schedulePoll } from './app.js';

// 值班视图按业务对象和动作找回焦点，不能按第几行定位。
const can = p => App.user?.permissions?.includes(p);
const currentPage = () => location.hash.replace(/^#\/?/, '').split('/')[0];
const isCurrent = view => view?.isConnected && !view.disposed && view.dataset.duty === currentPage();

function focusId(el) {
  const d = el?.dataset;
  if (!d) return '';
  return el.id || d.focus || d.sel || d.selall || d.pageDelta || d.batchIndex
    || (d.action && [d.view, d.action, d.id].join('/')) || el.getAttribute('href') || '';
}

function position(root, el = document.activeElement) {
  return { key: focusId(el), row: el?.closest('[data-row-key]')?.dataset.rowKey, top: root.scrollTop };
}

function resume(root, pos) {
  const controls = [...root.querySelectorAll('button:enabled,a[href],input:enabled,select:enabled,summary')];
  const target = controls.find(el => pos.key && pos.key === focusId(el) && el.getClientRects().length)
    || controls.find(el => pos.row && pos.row === el.closest('[data-row-key]')?.dataset.rowKey)
    || root.querySelector('[data-results]') || root.querySelector('[data-refresh], [data-dclose]');
  root.scrollTop = pos.top;
  target?.focus({ preventScroll: true });
  const rect = target?.getBoundingClientRect(), box = root.getBoundingClientRect();
  if (rect && (rect.bottom < box.top || rect.top > box.bottom)) target.scrollIntoView({ block: 'nearest' });
}

// 持续刷新只归还本次被替换的控件，不能从抽屉、搜索框或确认框抢焦点。
function repaint(view, render, list = true) {
  const el = document.activeElement;
  const pos = position(view);
  render();
  view.scrollTop = pos.top;
  // 快速后退时进场帧和退场动画可能重叠，按抽屉真实生命周期判断焦点归属。
  if (list && view.returnTo && (el === document.body || (!drawerOpen() && el.closest('.drawer')))) resume(view, view.returnTo);
  else if (!el.isConnected || (view.dataset.duty === 'transfers' && pos.key && view.contains(el)
    && document.activeElement === document.body)) resume(view, pos);
  if (list) view.returnTo = null;
}

function mountDuty(key, title, html, st = App.state[key]) {
  if (currentPage() !== key) return;
  // 从任务或恢复详情用浏览器返回时，旧抽屉仍挂在 body 上。
  closeDrawer(true);
  $('#app').innerHTML = shell(key, title, html);
  const view = $('#view'), layout = view.closest('.layout');
  view.dataset.duty = key;
  layout.classList.add('duty-layout');
  view.returnTo = st.returnTo;
  st.returnTo = null;
  view.addEventListener('click', e => {
    const link = e.target.closest('a[href^="#/"]');
    if (link && !e.ctrlKey && !e.metaKey && !e.shiftKey) st.returnTo = position(view, link);
  });
  const nav = layout.querySelector('.sidebar'), toggle = layout.querySelector('.topbar-menu');
  const mobile = matchMedia('(max-width:720px)');
  nav.id = 'duty-nav';
  toggle.removeAttribute('data-ui-action');
  toggle.setAttribute('aria-controls', nav.id);
  function menu(open) {
    nav.toggleAttribute('data-mobile-open', open);
    toggle.setAttribute('aria-expanded', String(open));
  }
  const reset = event => {
    // 断点通知可能晚于本次展开操作，不能撤销刚发生的键盘或鼠标选择。
    if (event?.matches && nav.hasAttribute('data-mobile-open')) return;
    if (mobile.matches && nav.contains(document.activeElement)) toggle.focus();
    menu(false);
  };
  reset();
  mobile.addEventListener('change', reset);
  toggle.onclick = () => {
    menu(!nav.hasAttribute('data-mobile-open'));
    if (nav.hasAttribute('data-mobile-open')) nav.querySelector('a.active').focus();
  };
  nav.addEventListener('click', e => { if (mobile.matches && e.target.closest('a')) reset(); });
  layout.addEventListener('keydown', e => {
    if (e.key === 'Enter' && e.target.closest('button,a,summary')) e.stopPropagation();
    if (e.key === 'Escape' && nav.hasAttribute('data-mobile-open')) {
      e.stopPropagation();
      menu(false);
      toggle.focus();
    }
  });
  view.onModalOpen = ov => {
    const base = view.detail?.drawer || layout;
    const root = base === layout ? view : base;
    const pos = position(root);
    base.inert = true;
    ov.querySelector('h3').id = 'duty-dialog-title';
    ov.querySelector('.modal').setAttribute('aria-labelledby', 'duty-dialog-title');
    ov.querySelector('[data-close]').focus();
    ov.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.key === 'Escape') { e.preventDefault(); closeModal(ov); }
      if (e.key !== 'Tab') return;
      const nodes = [...ov.querySelectorAll('button:enabled,a[href],input:enabled,select:enabled,textarea:enabled,summary,[role="option"][tabindex="0"]')]
        .filter(el => el.getClientRects().length);
      if (document.activeElement === (e.shiftKey ? nodes[0] : nodes.at(-1))) {
        e.preventDefault();
        (e.shiftKey ? nodes.at(-1) : nodes[0])?.focus();
      }
    });
    ov.addEventListener('bm:dismiss', () => {
      base.inert = false;
      if (isCurrent(view) && root.isConnected) resume(root, pos);
    }, { once: true });
  };
  window.addEventListener('hashchange', () => {
    mobile.removeEventListener('change', reset);
    view.disposed = true;
    if (view.isConnected) closeModal();
    if (view.detail) closeDrawer();
  }, { once: true });
  return view;
}

// 后发请求优先，失败时仍继续轮询。抽屉打开期间也要重新核对该条记录。
function pollDuty(view, interval, load) {
  const key = view.dataset.duty;
  let seq = 0;
  async function refresh() {
    if (!isCurrent(view)) return;
    clearTimeout(App.timer);
    App.pendingPoll = null;
    const id = ++seq;
    const active = () => id === seq && isCurrent(view);
    const button = view.querySelector('[data-refresh]');
    button.setAttribute('aria-busy', 'true');
    try {
      await Promise.all([load(active), view.detail?.refresh?.()]);
    } finally {
      if (active()) {
        button.removeAttribute('aria-busy');
        schedulePoll(key, refresh, typeof interval === 'function' ? interval() : interval);
      }
    }
  }
  view.refresh = refresh;
  view.querySelector('[data-refresh]').onclick = refresh;
  return refresh();
}
function failure(e) {
  return e?.status === 403 ? '无权限' : '暂不可用';
}

export { can, isCurrent, mountDuty, pollDuty, position, resume, repaint, failure };
