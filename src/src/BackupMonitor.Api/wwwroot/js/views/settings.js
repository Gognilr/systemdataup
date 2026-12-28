/* 存储设置 · 目录和复查分别提交，容量只使用各自的卷数据。 */
import { api } from '../api.js';
import { App, LOADERS } from '../state.js';
import { $, esc, fmtDT, toast, confirmModal, openModal, closeModal, skeleton } from '../ui.js';
import { can, failure, isCurrent, mountDuty, repaint } from '../duty.js';
import { read, allPages } from './storage-scope.js';

const source = { database: '管理端配置', configuration: 'appsettings 配置文件', default: '程序默认目录' };
const valid = n => Number.isSafeInteger(n) && n >= 0;
const count = n => valid(n) ? n : '未知';
const ageLimit = 60000;
const stamp = () => fmtDT(new Date().toISOString());

function bytes(n) {
  if (!valid(n)) return '未知';
  const units = ['B','KiB','MiB','GiB','TiB','PiB'];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return Number(n.toFixed(2)) + ' ' + units[i];
}

function volume(path, title, expired) {
  const { freeBytes: free, totalBytes: total } = path;
  if (expired) return '<p class="cell-warn">容量快照过旧，请刷新核对</p>';
  if (free == null || total == null) return '<p class="hint">卷容量未知</p>';
  if (!valid(total) || !total || !valid(free) || free > total)
    return '<p class="cell-warn">卷容量数据异常，无法计算使用率</p>';

  // 与总览相同，避免接近边界时将非零余量显示为已满。
  const used = total - free;
  const percent = used / total * 100;
  const label = free && percent >= 99.95 ? '<100%' : used && percent < 0.05 ? '<0.1%' : Number(percent.toFixed(1)) + '%';
  const critical = free / total <= 0.05;
  const risk = free === 0 ? '已满' : critical ? '余量 ≤ 5%' : '';
  return `<div class="capacity-card${critical ? ' is-critical' : ''}">
    <div class="capacity-stat"><strong>${esc(label)}<small> 已用</small></strong>
      <span class="capacity-free">${risk}　剩余 ${bytes(free)}</span></div>
    <div class="capacity-meter" role="meter" aria-label="${title}所在卷已用比例" aria-valuemin="0" aria-valuemax="100"
      aria-valuenow="${percent}" aria-valuetext="${esc(label)}"><span style="width:${percent}%"></span></div>
    <div class="capacity-caption">已用 ${bytes(used)} / 共 ${bytes(total)}</div>
  </div>`;
}

function pathCard(key, title, note) {
  return `<article class="card">
    <header><h2>${title}</h2><span id="${key}Health"></span></header>
    <div id="${key}Volume"></div>
    <div id="${key}Path"></div>
    <div class="storage-path-input">
      <input id="st_${key}" aria-label="${title}配置值" data-root="${key}" class="mono" placeholder="留空使用配置文件或程序默认目录">
      <button data-pick="st_${key}" data-focus="pick-${key}" data-title="${title}">浏览…</button>
    </div>
    <div class="hint">${note}</div>
    <div class="store-draft" id="${key}Draft"></div>
  </article>`;
}

function settingsHtml() {
  return `<section class="duty-head"><div class="duty-title"><h1>存储设置</h1><span id="serverName"></span></div>
    <div class="duty-tools"><span id="storageAt"></span><button data-refresh>刷新</button></div></section>
    <div id="storageBody">
      <div id="storageError" role="alert"></div>
      <div id="storageForm" hidden>
        <div class="store-pair">
          ${pathCard('repo','备份存放目录','新备份写入此处，已入库文件留在原路径。')}
          ${pathCard('stage','上传暂存目录','分块先写入这里，提交后清理。请留足最大单份备份所需空间。')}
        </div>
        <div class="store-stats card">
          <div>全库可用备份 · 逻辑量<strong id="logical">读取中…</strong><small>按文件大小合计，可跨卷</small></div>
          <div>回收站 · 逻辑占用<strong id="recycle">读取中…</strong><small>仍保留文件，实际释放量未知</small></div>
          <div>仓库目录实占<strong>未提供</strong><small>卷已用包含同卷的其他文件</small></div>
        </div>
        <div id="storageRisk"></div>
        <section class="card">
          <header><h2>同时上传上限</h2><span id="uploadUsage"></span></header>
          <div class="duty-tools">
            <label for="st_limit">会话数上限（1–64）</label>
            <input id="st_limit" type="number" min="1" max="64" step="1" placeholder="不变">
            <span>每个业务单元占一个上传名额，预检不占用。新上限从下次取名额起生效。</span>
          </div>
          <div class="store-save"><span id="stStatus" role="status"></span>
            <button id="st_reset" hidden>恢复生效值</button>
            <button class="primary" id="st_save">保存设置</button></div>
        </section>
      </div>
      <div class="store-pair">
        <section class="card" id="cfgBackupCard">${skeleton(3)}</section>
        <section class="card" id="reverifyCard">
          <header><h2>备份定期复查</h2><span id="rvCurrent"></span></header>
          <div id="rvError" role="alert"></div>
          <div id="rvForm" hidden>
            <p class="hint">按最久未复查优先重算 SHA-256，检查入库后损坏、误删或加密。复查会占用磁盘读取带宽。</p>
            <label><input type="checkbox" id="rv_enabled"> 启用定期复查</label>
            <div class="form-grid">
              <label>间隔小时（1–720）<input id="rv_interval" type="number" min="1" max="720" required></label>
              <label>每轮份数（1–200）<input id="rv_batch" type="number" min="1" max="200" required></label>
            </div>
            <div class="store-save"><span id="rvStatus" role="status"></span>
              <button id="rv_reset" hidden>恢复生效值</button><button id="rv_save">保存复查设置</button></div>
          </div>
        </section>
      </div>
    </div>`;
}

function showPath(key, path, title, expired) {
  const ok = path.exists === true && path.writable === true;
  const health = ok ? '目录可写' : path.exists === false ? '未找到目录' : path.writable === false ? '不可写' : '可写性未知';
  $('#' + key + 'Health').innerHTML = `<span class="status status--${ok ? 'ok' : 'wait'}">${health}</span>`;
  $('#' + key + 'Volume').innerHTML = volume(path, title, expired);
  $('#' + key + 'Path').innerHTML = `<div class="hint">当前生效 · ${esc(source[path.source] || '来源未知')}</div>
    <code>${esc(path.effectivePath || '路径未知')}</code>
    ${path.problem ? `<p class="cell-warn">${esc(path.problem)}</p>` : ''}`;
}

function showStorage(s, expired) {
  $('#serverName').textContent = '服务端 · ' + (s.serverHostname || '主机名未知');
  showPath('repo', s.repository, '仓库', expired);
  showPath('stage', s.staging, '暂存', expired);
  const full = valid(s.activeUploads) && s.maxConcurrentUploadsTotal > 0 && s.activeUploads >= s.maxConcurrentUploadsTotal;
  $('#uploadUsage').textContent = `当前在传 ${count(s.activeUploads)} / ${count(s.maxConcurrentUploadsTotal)}${full ? ' · 已达上限' : ''}`;
  const reasons = [];
  if (s.backupSetsOutsideRoot > 0)
    reasons.push(`当前仓库根之外有 ${count(s.backupSetsOutsideRoot)} 份备份。旧文件不会随配置迁移，自动清理仅能删除当前根内的文件。`);
  if (!valid(s.inFlightUploads)) reasons.push('在途会话数未知，暂不可修改目录。');
  else if (s.inFlightUploads)
    reasons.push(`${s.inFlightUploads} 个传输未结束，目录已锁定，可单独调整上限。<a href="#/transfers">查看传输</a>`);
  $('#storageRisk').innerHTML = reasons.length ? `<div class="notice warning">${reasons.join('<br>')}</div>` : '';
}

async function totals(view, current) {
  async function statistic(selector, permission, load) {
    const el = view.querySelector(selector);
    if (!can(permission)) { el.textContent = '无权限'; return; }
    el.textContent = '读取中…';
    try {
      const value = await load();
      if (current()) el.textContent = value;
    } catch (e) { if (current()) el.textContent = failure(e); }
  }
  await Promise.all([
    statistic('#logical', 'tasks.read', async () => {
      const { capacity } = await read('reports/task-summary');
      // measuredAt 是报表卷的时间，不能用报表卷覆盖生效路径的独立读数。
      const at = capacity?.measuredAt;
      if (at && (!Number.isFinite(Date.parse(at)) || Date.parse(at) > Date.now()))
        return bytes(capacity?.repositoryBytes) + ' · 报表卷时间异常';
      const old = at && Date.now() - Date.parse(at) > ageLimit;
      return bytes(capacity?.repositoryBytes) + (old ? ' · 报表卷采样过旧' : '');
    }),
    statistic('#recycle', 'backups.read', async () => {
      const rows = await allPages('backups/groups?status=recycle_bin', r => r.clientId && r.taskId && r.clientId + '/' + r.taskId, current);
      if (!rows.every(r => valid(r.totalBytes))) return '未知';
      return bytes(rows.reduce((sum, r) => sum + r.totalBytes, 0));
    })
  ]);
}

// 同一页面两个独立表单。刷新只回填未改字段。编辑期间服务端也改了同一字段时保留草稿，提示核对。
function bindForm(view, { prefix, path, form, error, values, describe, payload, confirm }) {
  const root = view.querySelector(form);
  const warning = view.querySelector(error);
  const status = $('#' + prefix + 'Status');
  const save = $('#' + prefix + '_save');
  const reset = $('#' + prefix + '_reset');
  const controls = [...root.querySelectorAll('input')];
  const value = el => el.type === 'checkbox' ? el.checked : el.value;
  const set = (el, next) => {
    if (el.type === 'checkbox') el.checked = next;
    else if (el.value !== next) el.value = next;
  };
  let submitted;
  let data, baseline, version = 0, pending = false, readable = false, conflict = false;
  const current = () => isCurrent(view);
  const dirty = el => el.validity.badInput || value(el) !== baseline[el.id];
  function update(message = '') {
    const locked = prefix === 'st' && data?.inFlightUploads !== 0;
    const pathChanged = controls.some(el => el.dataset.root && dirty(el));
    const changed = controls.some(dirty);
    if (!changed) conflict = false;
    reset.hidden = !changed;
    reset.disabled = pending || !readable;
    save.disabled = pending || !readable || (locked && pathChanged);
    for (const el of controls) {
      el.disabled = pending || (locked && el.dataset.root);
      if (el.dataset.root) {
        const key = el.dataset.root;
        root.querySelector(`[data-pick="${el.id}"]`).disabled = el.disabled;
        $('#' + key + 'Draft').textContent = dirty(el)
          ? '未保存 · ' + (el.value.trim() || '清除指定路径，回退至配置文件或默认目录') : '';
      }
    }
    status.textContent = message || (locked && pathChanged ? '目录草稿已保留，请等待解锁或恢复生效值。'
      : conflict ? '生效配置已变化，请核对未保存的输入。'
      : changed ? '有未保存的修改' : prefix === 'st' ? '路径留空使用回退配置。保存时建目录并试写。' : '');
  }
  root.addEventListener('input', () => update());
  reset.onclick = () => {
    for (const el of controls) set(el, baseline[el.id]);
    update();
    save.focus();
  };
  async function load(saved = false) {
    if (!current() || (pending && !saved)) return;
    const token = ++version;
    warning.textContent = data ? '' : '正在读取…';
    try {
      const result = await read(path);
      if (!current() || token !== version) return;
      const next = values(result);
      const adjusted = saved && controls.some(el => submitted[el.id] !== next[el.id]
        && !(el.id === 'st_limit' && submitted[el.id] === ''));
      for (const el of controls) {
        if (baseline && !saved && dirty(el)) {
          if (baseline[el.id] !== next[el.id]) conflict = true;
        } else set(el, next[el.id]);
      }
      data = result;
      baseline = next;
      readable = true;
      describe(data);
      root.hidden = false;
      warning.textContent = '';
      if (saved) pending = false;
      update(adjusted ? '服务端回读与提交值不同，已显示实际生效值，请核对。' : saved ? '已保存 · 已回读服务端当前值' : '');
    } catch (e) {
      if (!current() || token !== version) return;
      if (e.status === 403) {
        root.hidden = true;
        if (prefix === 'st') {
          view.querySelector('#storageBody').innerHTML = '<div class="duty-empty" role="alert">无权限读取存储设置</div>';
          view.querySelector('#serverName').textContent = '';
          view.querySelector('#storageAt').textContent = '';
          view.disposed = true;
          view.querySelector('[data-refresh]').onclick = () => vSettings();
          return;
        }
        $('#rvCurrent').textContent = '';
      }
      readable = false;
      pending = false;
      warning.textContent = (saved ? '已提交，回读失败。' : '') + '配置读取' + failure(e)
        + (data ? '，上次快照仅供核对，草稿已保留。请刷新。' : '，请刷新。');
      if (data) update();
    }
  }
  save.onclick = async () => {
    if (pending || !readable || !current() || !can('system.manage')) return;
    for (const el of controls) if (!el.reportValidity()) return;
    const body = payload();
    const message = confirm(data, body);
    const token = ++version;
    if (message && !await confirmModal(message)) return;
    if (!current() || token !== version) return;
    submitted = Object.fromEntries(controls.map(el => [el.id, value(el)]));
    pending = true;
    update('正在保存…');
    try {
      await api('/api/v1/admin/' + path, { method:'PUT', body });
      if (!current()) return;
      await load(true);
    } catch (e) {
      if (!current()) return;
      pending = false;
      warning.textContent = '保存失败 · ' + e.message;
      update('输入已保留');
    }
    if (current() && document.activeElement === document.body) (save.disabled ? view.querySelector('[data-refresh]') : save).focus({preventScroll:true});
  };
  return load;
}

function storageForm(view) {
  let expiry;
  for (const button of view.querySelectorAll('[data-pick]')) {
    button.onclick = async () => {
      const input = $('#' + button.dataset.pick);
      const original = input.value;
      const picked = await pickDirectory(button.dataset.title, input.value.trim(), view.hostname);
      if (picked && isCurrent(view) && !input.disabled && input.value === original) {
        input.value = picked;
        input.dispatchEvent(new Event('input', {bubbles:true}));
      }
    };
  }
  return bindForm(view, {
    prefix:'st', path:'storage-settings', form:'#storageForm', error:'#storageError',
    values: s => ({
      st_repo:s.repository.configuredPath ?? '', st_stage:s.staging.configuredPath ?? '',
      st_limit:String(s.maxConcurrentUploadsTotal ?? '')
    }),
    describe(s) {
      view.hostname = s.serverHostname;
      $('#storageAt').textContent = '读取于 ' + stamp();
      showStorage(s, false);
      clearTimeout(expiry);
      expiry = setTimeout(() => { if (isCurrent(view)) showStorage(s, true); }, ageLimit);
      const seq = view.statistics = Symbol();
      totals(view, () => isCurrent(view) && view.statistics === seq);
    },
    payload: () => ({
      repositoryPath: $('#st_repo').value.trim() || null, stagingPath: $('#st_stage').value.trim() || null,
      maxConcurrentUploadsTotal: $('#st_limit').value === '' ? null : Number($('#st_limit').value)
    }),
    confirm(s, body) {
      const changes = [];
      if (body.repositoryPath !== (s.repository.configuredPath || null))
        changes.push('备份存放目录 → ' + (body.repositoryPath || '回退配置'));
      if (body.stagingPath !== (s.staging.configuredPath || null))
        changes.push('上传暂存目录 → ' + (body.stagingPath || '回退配置'));
      return changes.length && `确认修改服务端 ${s.serverHostname || ''} 的存储路径？${changes.join('。')}。保存时会创建并试写指定目录。新备份按新路径写入，旧备份留在原处，根外文件无法自动清理。可再次修改配置。`;
    }
  });
}

function reviewForm(view) {
  return bindForm(view, {
    prefix:'rv', path:'reverify-settings', form:'#rvForm', error:'#rvError',
    values:s => ({rv_enabled:s.enabled, rv_interval:String(s.intervalHours), rv_batch:String(s.batchSize)}),
    describe(s) {
      $('#rvCurrent').textContent = `生效中 · ${s.enabled ? '启用' : '停用'} · 每 ${s.intervalHours} 小时 ${s.batchSize} 份`;
    },
    payload:() => ({enabled:$('#rv_enabled').checked, intervalHours:Number($('#rv_interval').value), batchSize:Number($('#rv_batch').value)}),
    confirm:(s, body) => s.enabled && !body.enabled && '停用全库定期复查？后台将停止生成复查工作项。可重新启用，仍可手动重新校验。'
  });
}

function backupPanel(view) {
  const card = view.querySelector('#cfgBackupCard');
  let version = 0, busy = false;
  async function load() {
    if (!isCurrent(view) || busy) return;
    const token = ++version;
    try {
      const s = await read('config-backup/status');
      if (!isCurrent(view) || token !== version) return;
      const latest = s.latestExportedAt
        ? `${fmtDT(s.latestExportedAt)} · ${esc(s.latestFileName)} · ${bytes(s.latestSizeBytes)}`
        : s.packageCount === 0 ? '尚无导出包' : '导出时间未知';
      repaint(view, () => {
        card.innerHTML = `<header><h2>配置备份包</h2>
          <span class="status status--${s.overdue ? 'wait' : 'mut'}">${s.overdue ? '需要导出' : '手动导出'} · 提醒阈值 ${count(s.overdueDays)} 天</span></header>
          <p>最近导出　${latest}</p><code>${esc(s.directory || '目录未知')}</code>
          <p class="hint">含服务端密钥、客户端 CA、HTTPS 证书和数据库，备份文件需另行保存。请将配置包安全转存到其他机器。</p>
          ${s.lastRemoteExport?.status === 'failed' ? '<p class="cell-warn">上次远程导出失败，请核对服务端记录。</p>' : ''}
          <div class="duty-tools"><button id="cb_export">立即导出</button>
          <button id="cb_download" ${s.packageCount > 0 ? '' : 'disabled'}>下载最近一份</button>
          <span>一次性链接 · 限时有效</span></div>`;
        $('#cb_export').onclick = () => request(false, s);
        $('#cb_download').onclick = () => request(true, s);
      }, false);
    } catch (e) {
      if (isCurrent(view) && token === version) card.textContent = '配置备份状态' + failure(e) + '，请刷新';
    }
  }
  async function request(download, s) {
    if (busy || !can('system.manage')) return;
    const token = ++version;
    const action = download ? '申请一次性限时链接并下载服务端签发时最新的配置备份包？已下载的副本无法撤回。'
      : `导出配置备份包到服务端 ${s.directory || '配置目录'}？会在服务端创建包含私钥及数据库的文件，请妥善转存。`;
    if (!await confirmModal(action) || !isCurrent(view) || token !== version) return;
    busy = true;
    const btn = $(download ? '#cb_download' : '#cb_export');
    const label = btn.textContent;
    card.querySelectorAll('button').forEach(b => { b.disabled = true; });
    btn.textContent = download ? '正在申请…' : '正在导出…';
    try {
      const result = await api('/api/v1/admin/config-backup/' + (download ? 'download-token' : 'export'), { method:'POST' });
      if (!isCurrent(view)) return;
      if (download) {
        if (!/^\/api\/v1\/config-backup-downloads\/[A-Za-z0-9_-]+$/.test(result.downloadUrl)) throw new Error();
        window.location.href = result.downloadUrl;
      } else if (result.status === 'succeeded') toast('配置备份包已导出，请下载并异机保管', 'ok');
      else toast('已收到导出响应，请核对最新状态');
    } catch {
      if (isCurrent(view)) toast(download ? '下载申请失败，请核对权限和可用配置包' : '导出未确认，请核对服务端状态', 'err');
    } finally {
      busy = false;
      if (isCurrent(view)) {
        btn.textContent = label;
        $('#cb_export').disabled = false;
        $('#cb_download').disabled = !(s.packageCount > 0);
        if (!download) await load();
        if (isCurrent(view) && document.activeElement === document.body)
          card.querySelector(download ? '#cb_download' : '#cb_export')?.focus({preventScroll:true});
      }
    }
  }
  return load;
}

export async function vSettings() {
  App.state.settings ??= {};
  const allowed = can('system.manage');
  const view = mountDuty('settings','存储设置', allowed ? settingsHtml()
    : '<div id="storageBody"><div role="alert" class="duty-empty">无权限读取存储设置</div></div>');
  if (!view || !allowed) return;
  const loaders = [storageForm(view), reviewForm(view), backupPanel(view)];
  const refresh = async () => {
    if (!isCurrent(view)) return;
    await Promise.all(loaders.map(load => load()));
    if (isCurrent(view)) repaint(view, () => {});
  };
  LOADERS.settings = refresh;
  view.querySelector('[data-refresh]').onclick = refresh;
  await refresh();
}


function pickDirectory(title, startPath, serverHostname) {
  return new Promise(resolve => {
    let settled = false;
    let current = null;         // 当前所在目录，null 表示磁盘列表
    let selected = null;        // 选中的目录（点击列表项即选中）
    let newName = '';           // 新建子目录名。每次重绘都会重建输入框，值必须自己留着

    const finish = value => { if (!settled) { settled = true; resolve(value); } };
    const heading = serverHostname ? `在服务端 ${serverHostname} 上选择${title}` : `选择${title}`;
    const ov = openModal(heading, `<div id="dpick">${skeleton(4)}</div>`, { okText: '选择此目录' });
    ov.addEventListener('bm:dismiss', () => finish(null));

    const bodyEl = () => ov.querySelector('#dpick');
    const okBtn = ov.querySelector('[data-ok]');

    okBtn.addEventListener('click', () => {
      if (!snapshot || okBtn.disabled) return;
      const target = selected || current;
      if (!target) { toast('请先选择一个目录', 'err'); return; }
      // 新建子目录名留空就是选中当前目录本身。目录不必事先存在——
      // 保存设置时会建出来，所以这里不需要一个"新建文件夹"的写接口。
      const extra = newName.trim();
      finish(extra ? joinPath(target, extra) : target);
      closeModal(ov);
    });

    ov.addEventListener('click', async ev => {
      const el = ev.target.closest('[data-dact]');
      if (!el) return;
      const act = el.dataset.dact;
      if (act === 'open') await load(el.dataset.path);
      else if (act === 'up') await load(el.dataset.path || null);
      else if (act === 'drives') await load(null);
      else if (act === 'select') { selected = el.dataset.path; paint(); }
      else if (act === 'retry') await load(current);
    });

    ov.addEventListener('input', ev => {
      if (ev.target.id !== 'dpick_new') return;
      newName = ev.target.value;
      const preview = ov.querySelector('[data-dpreview]');
      if (preview) preview.textContent = previewPath();
    });

    let snapshot = null;

    let version = 0;
    async function load(path) {
      const token = ++version;
      selected = current = null;
      okBtn.disabled = true;
      bodyEl().innerHTML = `<div class="hint">正在读取 ${path ? esc(path) : '磁盘列表'}…</div>${skeleton(4)}`;
      try {
        const query = path ? `?path=${encodeURIComponent(path)}` : '';
        const data = await read(`storage-settings/browse${query}`);
        if (!ov.isConnected || version !== token) return;
        snapshot = data;
        current = snapshot.path || null;
        selected = current;
        paint();
      } catch (e) {
        if (!ov.isConnected || version !== token) return;
        snapshot = null;
        bodyEl().innerHTML = `<div class="empty">${esc(e.message)}</div>
          <div class="dirbar"><button class="small" data-dact="drives">回到磁盘列表</button></div>`;
      }
    }

    function paint() {
      if (!snapshot) return;
      okBtn.disabled = !(selected || current);
      const scroll = ov.querySelector('.dirtree')?.scrollTop || 0;
      const refocus = document.activeElement?.dataset.dact === 'select';
      const notes = [];
      if (snapshot.truncated) notes.push('这个目录下的子目录太多，只列出了一部分。');
      if (snapshot.deniedCount) notes.push(`有 ${snapshot.deniedCount} 个子目录没有访问权限，未能列出。`);
      // 网络盘这条只在磁盘列表这一层说：那正是有人找不到自己映射的 Z: 盘、
      // 以为功能坏了的时刻。服务以 LocalSystem 运行，盘符映射是按登录会话的，服务看不到。
      if (snapshot.isDriveList)
        notes.push('这些是服务端本机的磁盘。映射的网络盘符（如 Z:）不会出现在这里——要存到 NAS，请关掉本窗口、在输入框里手工填写 UNC 路径（如 \\\\nas\\backup），并确保服务器的机器账户对该共享有写权限。');

      const rows = snapshot.entries.map(e => `
        <div class="dnode${selected === e.path ? ' is-picked' : ''}">
          <button class="dname" data-dact="select" data-path="${esc(e.path)}">${esc(e.name)}</button>
          ${e.isDrive && e.freeBytes != null
            ? `<span class="dmeta">剩余 ${bytes(e.freeBytes)} / 共 ${bytes(e.totalBytes)}</span>`
            : ''}
          <button class="small" data-dact="open" data-path="${esc(e.path)}">打开</button>
        </div>`).join('');

      bodyEl().innerHTML = `
        <div class="dirbar">
          <button class="small" data-dact="drives">‹ 磁盘</button>
          ${current && snapshot.parentPath
            ? `<button class="small" data-dact="up" data-path="${esc(snapshot.parentPath)}">‹ 上一级</button>`
            : ''}
          <code class="dirpath">${esc(current || '磁盘列表')}</code>
        </div>
        ${notes.map(n => `<div class="hint">${esc(n)}</div>`).join('')}
        <div class="dirtree">${rows || '<div class="empty">这个目录下没有子目录</div>'}</div>
        <div class="frow" style="margin-top:12px">
          <label for="dpick_new">在选中目录下新建子目录（可选）</label>
          <input id="dpick_new" class="mono" value="${esc(newName)}" placeholder="如 BackupRepository">
          <div class="hint">目录不必事先存在，保存设置时会自动创建。</div>
        </div>
        <div class="hint">当前选中：<code class="dirpath" data-dpreview>${esc(previewPath())}</code></div>`;
      ov.querySelector('.dirtree').scrollTop = scroll;
      if (refocus) ov.querySelector('.is-picked .dname')?.focus({preventScroll:true});
    }

    /* 点"选择此目录"最终会得到哪个路径——把它一直摆在眼前，
       不要让人点完确定才发现少了一层或多了一层。 */
    function previewPath() {
      const base = selected || current;
      if (!base) return '（未选择）';
      const extra = newName.trim();
      return extra ? joinPath(base, extra) : base;
    }

    load(startPath || null);
  });
}

/* 拼接 Windows 路径：只负责补一个反斜杠，真正的合法性由服务端在保存时判定。 */
function joinPath(base, name) {
  return base.replace(/[\\/]+$/, '') + '\\' + name.replace(/^[\\/]+/, '');
}
