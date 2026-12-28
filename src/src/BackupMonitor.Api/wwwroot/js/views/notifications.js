/* js/views/notifications.js —— 通知设置 + 通知投递，两 Tab 同页呈现 */
import { api } from '../api.js';
import { App, LOADERS } from '../state.js';
import {
  $, esc, L, optsOf, shortId, absTime, tableHtml, pagerHtml,
  toast, errToast
} from '../ui.js';
import { can, mountDuty, pollDuty, position, repaint, failure } from '../duty.js';
import { loading } from '../app.js';

// 仅在两个通知标签之间保留未保存的表单，不写入全局状态或浏览器存储。
let draft;
window.addEventListener('hashchange', () => {
  if (!location.hash.startsWith('#/notifications')) draft = null;
});

export async function vNotifications(tab = 'settings') {
  App.state.notifications = App.state.notifications || { tab: 'settings', page: 1, pageSize: 15, status: '', channel: '', totalCount: 0 };
  const st = App.state.notifications;
  st.tab = tab === 'deliveries' ? 'deliveries' : 'settings';
  const view = mountDuty('notifications', '通知', `<div class="tabbar" id="notificationTabs" role="tablist">
    <a role="tab" aria-selected="${st.tab === 'settings'}" class="tab ${st.tab === 'settings' ? 'active' : ''}" href="#/notifications/settings">通知设置</a>
    <a role="tab" aria-selected="${st.tab === 'deliveries'}" class="tab ${st.tab === 'deliveries' ? 'active' : ''}" href="#/notifications/deliveries">通知投递</a>
  </div><div id="notificationBody">${loading()}</div>`);
  if (!view) return;
  const settings = st.tab === 'settings';
  if (!can(settings ? 'system.manage' : 'alerts.read')) {
    $('#notificationBody').innerHTML = '<div class="duty-empty">无权限查看此页</div>';
    return;
  }
  if (!settings) return renderDeliveries(view);
  if (draft?.user === App.user && draft?.body) {
    $('#notificationBody').replaceWith(draft.body);
    view.scrollTop = draft.scroll;
  } else {
    await renderSettings();
  }
  const body = view.querySelector('#notificationBody');
  body.oninput = () => { draft = { user: App.user, body, scroll: view.scrollTop }; };
  view.addEventListener('scroll', () => {
    if (draft?.body === body) draft.scroll = view.scrollTop;
  });
}

/* 整改批次 C · C1：凭据类字段（SMTP 密码 / webhook 地址）后端已改为掩码回显（"__UNCHANGED__"
 * 表示已配置但不回显明文，null 表示未配置）。密码/webhook 输入框不再回填 value，
 * 只用 placeholder 提示当前是否已配置；用户不重新输入则保存时提交掩码本身，
 * 后端据此保留库里原值不变。*/
const UNCHANGED = '__UNCHANGED__';

/* 每个渠道一套筛选（R24）。
   在此之前只有渠道总开关：启用邮件 = 每一条告警都发。20 多类告警里
   「客户端 CPU 吃紧」「客户端版本落后」最容易变成没人看的背景噪音，
   而它们一旦被习惯性忽略，「备份复查未通过」也会跟着被忽略——
   报警的可信度是整体的，摊薄了就都没了。

   措辞上要一直说清楚一件事：**这里筛的是「发不发」，不是「报不报」**。
   被筛掉的告警照样在管理网页和客户端托盘上看得见。 */
const LEVEL_OPTS = [
  ['critical', '只发严重'],
  ['warning', '严重 + 警告（默认）'],
  ['notice', '全部都发（含提示级）']
];

function filterBlock(id, filter, categories) {
  const min = filter?.minLevel || 'warning';
  const excluded = new Set(filter?.excludedCategories || []);
  const levelOpts = LEVEL_OPTS
    .map(([v, t]) => `<option value="${v}" ${min === v ? 'selected' : ''}>${t}</option>`).join('');
  const boxes = categories.map(c => `<label class="cat-pick"><input type="checkbox" data-cat="${id}" value="${esc(c.key)}"${excluded.has(c.key) ? ' checked' : ''}> ${esc(c.label)}</label>`).join('');
  return `<div class="frow"><label for="${id}_min">发送哪些告警</label><select id="${id}_min">${levelOpts}</select>
    </div>
    <details class="cat-filter"><summary>另外排除这些类别（已排除 <span id="${id}_cnt">${excluded.size}</span> 类）</summary>
      <div class="cat-grid">${boxes}</div></details>`;
}

function readFilter(id) {
  const excludedCategories = [...document.querySelectorAll(`[data-cat="${id}"]:checked`)].map(b => b.value);
  return { minLevel: $(`#${id}_min`).value, excludedCategories };
}

function redact(value) {
  return esc(String(value || '').replace(/https?:\/\/\S+/gi, '[地址已隐藏]')
    .replace(/((?:token|key|secret|password|密码)\s*[:=]\s*)\S+/gi, '$1[已隐藏]'));
}

function channel(id, name, config, fields) {
  return `<section class="card">
    <header class="duty-title"><h3>${name}</h3>
      <label><input type="checkbox" id="n_${id}_en" ${config.enabled ? 'checked' : ''}> 启用</label>
      <span id="n_${id}_state"></span></header>
    ${fields}
    <div class="duty-actions"><button class="small" id="n_${id}_test">发送测试${id === 'email' ? '邮件' : '消息'}</button>
      <span class="tip" role="status" id="n_${id}_result">${id === 'email' ? '使用当前表单，发给首位收件人' : '使用当前地址试发，不保存修改'}</span></div>
  </section>`;
}

async function renderSettings() {
  const body = $('#notificationBody');
  try {
    const s = await api('/api/v1/admin/notification-settings');
    if (!body.isConnected) return;
    const cats = s.availableCategories || [];
    const secModeOpts = [['auto', '自动协商（按端口）'], ['none', '不加密'], ['starttls', 'STARTTLS（如 587）'], ['ssl', '隐式 TLS/SSL（如 465）']]
      .map(([v, t]) => `<option value="${v}" ${(s.email.securityMode || 'auto') === v ? 'selected' : ''}>${t}</option>`).join('');
    const webhook = (id, name, config) => channel(id, name, config, `
      <div class="frow"><label for="n_${id}_url">Webhook 地址</label>
        <input id="n_${id}_url" class="mono" type="password" autocomplete="new-password"
          placeholder="${config.webhookUrl === UNCHANGED ? '已配置，留空则不修改' : '未配置，请复制机器人地址'}"></div>
      ${filterBlock('n_' + id + '_f', config.filter, cats)}
      ${id === 'ding' ? '<div class="hint">不支持加签，可使用自定义关键词「备份监控」。</div>' : ''}`);
    body.innerHTML = `<header class="duty-head"><div>
      <h1>通知渠道</h1><p>筛选只影响通知，不改变告警。试发不会保存设置，请在收件端核实。</p></div>
      <div class="duty-actions"><span id="n_state" role="status"></span><button class="primary" id="n_save">保存设置</button></div></header>
    <div class="notification-settings">
      ${channel('email', '邮件', s.email, `
      <div class="frow"><label for="n_email_to">收件人（每行一个）</label><textarea id="n_email_to">${esc((s.email.recipients || []).join('\n'))}</textarea></div>
      <div class="form-grid"><div class="frow"><label for="n_email_host">SMTP 服务器</label><input id="n_email_host" value="${esc(s.email.smtpHost || '')}"></div><div class="frow"><label for="n_email_port">SMTP 端口</label><input id="n_email_port" type="number" value="${esc(s.email.smtpPort || 587)}"></div>
      <div class="frow"><label for="n_email_sec">安全模式</label><select id="n_email_sec">${secModeOpts}</select></div>
      <div class="frow"><label for="n_email_user">SMTP 用户名</label><input id="n_email_user" value="${esc(s.email.smtpUsername || '')}"></div><div class="frow"><label for="n_email_pass">SMTP 密码</label><input id="n_email_pass" type="password" autocomplete="new-password" placeholder="${s.email.smtpPassword === UNCHANGED ? '已配置，留空则不修改' : '留空则匿名发送'}"></div>
      <div class="frow"><label for="n_email_from">发件人地址</label><input id="n_email_from" value="${esc(s.email.fromAddress || '')}"></div></div>
      ${filterBlock('n_email_f', s.email.filter, cats)}`)}
      ${webhook('wecom', '企业微信机器人', s.wecom)}
      ${webhook('ding', '钉钉机器人', s.dingtalk)}
    </div>
    <div class="notification-rules"><div class="card" id="thresholdCard">${loading()}</div>
      <div class="card" id="digestCard">${loading()}</div></div>`;

    const channels = [
      ['email', 'email', 'smtpPassword', $('#n_email_pass')],
      ['wecom', 'wecom', 'webhookUrl', $('#n_wecom_url')],
      ['ding', 'dingtalk', 'webhookUrl', $('#n_ding_url')]
    ];
    const saved = () => {
      for (const [id, key, field] of channels) {
        const enabled = s[key].enabled;
        const label = enabled ? '已启用' : key !== 'email' && !s[key][field] ? '未配置' : '已禁用';
        body.querySelector(`#n_${id}_state`).innerHTML = `<span class="status status--${enabled ? 'ok' : 'off'}">${label}</span>`;
      }
    };
    saved();
    let revision = 0;
    $('.notification-settings').oninput = e => {
      revision++;
      $('#n_state').textContent = '有未保存修改';
      const section = e.target.closest('section');
      section.querySelector('[id$="_state"]').textContent = '待保存';
      section.querySelector('[role=status]').textContent = '表单已修改，可重新试发';
    };
    function secret(key, field, input) {
      const value = field === 'smtpPassword' ? input.value : input.value.trim();
      return value || (s[key][field] === UNCHANGED ? UNCHANGED : null);
    }
    function valid(entries) {
      for (const [, , , input] of entries) {
        if (/^(?:__UNCHANGED__|[*＊•●·]+)$/i.test(input.value.trim())) {
          input.focus();
          toast('请勿输入掩码，保留已配置的凭据请留空', 'err');
          return false;
        }
      }
      return true;
    }

    const buildEmail = () => ({
      enabled: $('#n_email_en').checked,
      recipients: $('#n_email_to').value.split('\n').map(x => x.trim()).filter(Boolean),
      smtpHost: $('#n_email_host').value.trim() || null,
      smtpPort: Number($('#n_email_port').value) || 587,
      securityMode: $('#n_email_sec').value,
      smtpUsername: $('#n_email_user').value.trim() || null,
      // 留空 → 提交掩码常量，后端保留原密码；重新输入 → 提交新明文
      smtpPassword: secret('email', 'smtpPassword', $('#n_email_pass')),
      fromAddress: $('#n_email_from').value.trim() || null,
      filter: readFilter('n_email_f')
    });

    const save = $('#n_save');
    save.onclick = async () => {
      if (save.disabled || !valid(channels)) return;
      const sent = channels.map(([, , , el]) => el.value);
      const snapshot = revision;
      const hook = (id, key, field, el) => ({
        enabled: $(`#n_${id}_en`).checked, webhookUrl: secret(key, field, el), filter: readFilter(`n_${id}_f`)
      });
      const payload = { email: buildEmail(), wecom: hook(...channels[1]), dingtalk: hook(...channels[2]) };
      save.disabled = true;
      try {
        const data = await api('/api/v1/admin/notification-settings', { method: 'PUT', body: payload });
        if (!body.isConnected && draft?.body !== body) return;
        Object.assign(s, data);
        channels.forEach(([, key, field, el], i) => {
          if (el.value === sent[i]) el.value = '';
          if (s[key][field] === UNCHANGED) el.placeholder = '已配置，留空则不修改';
        });
        if (snapshot === revision) saved();
        body.querySelector('#n_state').textContent = snapshot === revision ? '已保存' : '已保存提交时的设置，仍有修改';
      } catch (e) {
        if (body.isConnected) toast(e.status === 403 ? '无权限保存' : '保存失败，请核对收件人、SMTP 和机器人配置', 'err');
      } finally { save.disabled = false; }
    };

    // 折叠起来的勾选数要在标题上看得见，否则「排除了几类」这件事被折叠藏掉了。
    body.querySelectorAll('[data-cat]').forEach(box => box.addEventListener('change', () => {
      const id = box.getAttribute('data-cat');
      const count = body.querySelectorAll(`[data-cat="${id}"]:checked`).length;
      const label = $(`#${id}_cnt`);
      if (label) label.textContent = count;
    }));

    renderThresholds();

    for (const entry of channels) {
      const [id, key, field, el] = entry;
      const btn = $(`#n_${id}_test`), result = $(`#n_${id}_result`);
      btn.onclick = async () => {
        if (save.disabled) return toast('正在保存，请稍后试发', 'err');
        if (btn.disabled || !valid([entry])) return;
        const email = id === 'email' ? buildEmail() : null;
        const recipient = email?.recipients[0], url = secret(key, field, el);
        if (email ? !recipient : !url) {
          toast(email ? '请先填写收件人' : '请先填写 Webhook 地址', 'err');
          return;
        }
        btn.disabled = true;
        result.textContent = '正在试发…';
        const snapshot = revision;
        try {
          await api('/api/v1/admin/notification-settings/' + (email ? 'test' : 'test-webhook'), {
            method: 'POST', body: email ? { email, recipient } : { channel: key, webhookUrl: url }
          });
          result.textContent = '测试请求已受理 · 无送达回执';
        } catch (e) {
          // 原始异常可能包含机器人地址或认证参数，只展示可识别的原因。
          const code = e.message?.match(/(?:HTTP|SMTP)\s*\d{3}|超时|认证失败|加签/i)?.[0];
          result.textContent = e.status === 403 ? '无权限试发' : '试发失败，请核对渠道配置 ' + (code || '');
        } finally {
          if (snapshot !== revision) result.textContent += '（试发后表单已修改）';
          btn.disabled = false;
        }
      };
    }
  } catch (e) { body.innerHTML = `<div class="empty">通知设置${failure(e)}</div>`; }
}

/* 告警触发阈值（R25）。
   与上面的筛选分工：**这里决定告警什么时候产生，上面决定产生之后发不发。**
   两者不能互相替代——阈值调高会让告警在网页上也一并消失，筛选只是不打扰人。

   这四个值一直存在于 system_settings 里、代码也一直在读，但界面上没有入口：
   一台常年 90% CPU 的 ERP 服务器要把阈值调到 95%，此前唯一的办法是连进数据库改 JSON。
   于是实际发生的是没人调，告警每天照报，报到没人看。 */
async function renderThresholds() {
  renderDigest();

  const card = $('#thresholdCard');
  if (!card) return;
  try {
    const t = await api('/api/v1/admin/alert-thresholds');
    if (!card.isConnected && !draft?.body.contains(card)) return;
    card.innerHTML = `<h3>告警触发阈值</h3>
      <p class="text-muted">阈值决定何时触发告警。如只需减少通知，请调整渠道的发送筛选。</p>
      <div class="form-grid">
        <div class="frow"><label for="th_cpu">客户端 CPU 使用率达到（%）</label>
          <input id="th_cpu" type="number" min="1" max="100" value="${esc(t.clientCpuPercent)}">
          <div class="hint">默认 85。常年满负荷的数据库 / ERP 服务器建议调到 95 或更高。</div></div>
        <div class="frow"><label for="th_mem">客户端内存使用率达到（%）</label>
          <input id="th_mem" type="number" min="1" max="100" value="${esc(t.clientMemoryPercent)}">
          <div class="hint">默认 90。SQL Server 会主动吃满内存，这类机器上 90% 属于正常。</div></div>
        <div class="frow"><label for="th_disk">源盘可用空间低于（%）</label>
          <input id="th_disk" type="number" min="1" max="99" value="${esc(t.clientDiskFreePercent)}">
          <div class="hint">默认 10。只看备份源文件所在的盘。</div></div>
        <div class="frow"><label for="th_renotify">未恢复时隔多久补发一次（小时）</label>
          <input id="th_renotify" type="number" min="1" max="720" value="${esc(t.renotifyHours)}">
          <div class="hint">默认 24。同一条告警一直不恢复时隔这么久重发一封「【仍未恢复】」。</div></div>
      </div>
      <div class="frow inline"><label><input type="checkbox" id="th_recover" ${t.recoveryNotify === false ? '' : 'checked'}> 告警恢复时也发一条「已恢复」</label></div>
      <div class="hint">仅对原告警已提交的渠道发送恢复通知，静默期间不发。告警状态请在告警页核实。</div>
      <button class="primary" id="th_save">保存阈值</button>`;
    card.querySelector('#th_save').addEventListener('click', saveThresholds);
  } catch (e) {
    if (!card.isConnected && !draft?.body.contains(card)) return;
    card.innerHTML = `<h3>告警触发阈值</h3><div class="empty">加载失败：${esc(e.message)}</div>`;
  }
}

/* 每日健康快报。

   这两个设置一直只能改数据库——于是每次开关它都要写一个迁移脚本，
   我们前两天就是这么干的。缺的就是这张卡。 */
async function renderDigest() {
  const card = $('#digestCard');
  if (!card) return;
  try {
    const d = await api('/api/v1/admin/daily-digest');
    if (!card.isConnected && !draft?.body.contains(card)) return;
    card.innerHTML = `<h3>每日健康快报</h3>
      <p class="text-muted">每天固定时刻发一封，逐台列出客户端的在线状态、CPU、内存和源盘可用，
        超过上面那组阈值的数字会标上 ⚠。备份数字只在有内容时才出现。</p>
      <div class="frow inline"><label><input type="checkbox" id="dg_en" ${d.enabled ? 'checked' : ''}> 启用每日健康快报</label></div>
      <div class="frow"><label for="dg_hour">发送时刻（整点，0~23）</label>
        <input id="dg_hour" type="number" min="0" max="23" value="${esc(d.hour)}">
        <div class="hint">默认 9 点：等早上的备份计划都跑完，数字反映的是备份之后的状态。</div></div>
      <div class="hint">若连续收不到快报，请检查服务端和通知渠道的运行情况。</div>
      <button class="primary" id="dg_save">保存快报设置</button>`;
    card.querySelector('#dg_save').addEventListener('click', saveDigest);
  } catch (e) {
    if (!card.isConnected && !draft?.body.contains(card)) return;
    card.innerHTML = `<h3>每日健康快报</h3><div class="empty">加载失败：${esc(e.message)}</div>`;
  }
}

async function saveDigest() {
  const btn = $('#dg_save');
  btn.disabled = true;
  try {
    await api('/api/v1/admin/daily-digest', { method: 'PUT', body: {
      enabled: $('#dg_en').checked,
      hour: Number($('#dg_hour').value) || 0
    } });
    btn.disabled = false;
    if (!btn.isConnected) return;
    toast('健康快报设置已保存', 'ok');
  } catch (e) {
    if (btn.isConnected) errToast(e);
    btn.disabled = false;
  }
}

async function saveThresholds() {
  const btn = $('#th_save');
  btn.disabled = true;
  try {
    await api('/api/v1/admin/alert-thresholds', { method: 'PUT', body: {
      clientCpuPercent: Number($('#th_cpu').value) || 85,
      clientMemoryPercent: Number($('#th_mem').value) || 90,
      clientDiskFreePercent: Number($('#th_disk').value) || 10,
      renotifyHours: Number($('#th_renotify').value) || 24,
      recoveryNotify: $('#th_recover').checked
    } });
    btn.disabled = false;
    if (!btn.isConnected) return;
    toast('告警阈值已保存', 'ok');
  } catch (e) {
    if (btn.isConnected) errToast(e);
    btn.disabled = false;
  }
}

function stage(r) {
  if (r.status === 'failed') return '<span class="status status--err pill">发送失败</span>';
  if (r.status === 'sent') return '<span class="status status--busy">已提交</span><span class="sub">无送达回执</span>';
  if (r.status === 'pending' && r.attemptCount > 0) return '<span class="status status--wait">待重试</span>';
  if (r.status === 'pending' && r.attemptCount === 0) return '<span class="status status--off">排队中</span>';
  return '阶段未知';
}

async function renderDeliveries(view) {
  const st = App.state.notifications;
  const options = (list, value) => optsOf(list).map(o =>
    `<option value="${o.v}" ${value === o.v ? 'selected' : ''}>${o.t}</option>`).join('');
  $('#notificationBody').innerHTML = `<header class="duty-head">
    <h1>通知投递</h1><div class="duty-tools">
      <select aria-label="状态" id="n_status"><option value="">全部状态</option>${options({pending:'排队与待重试',sent:'已提交',failed:'失败'}, st.status)}</select>
      <select aria-label="渠道" id="n_channel"><option value="">全部渠道</option>${options(L.channel, st.channel)}</select>
      <button class="primary" id="n_query">查询</button><button data-refresh>刷新</button></div>
    <p>已提交仅表示渠道受理，无法确认收件端送达或告警恢复。重试取决于派发策略和告警状态。</p>
    </header><div class="watch-table" id="nwrap">${loading()}</div>`;
  const wrap = $('#nwrap');
  $('#n_status').onchange = $('#n_channel').onchange = $('#n_query').onclick = () => {
    st.status = $('#n_status').value;
    st.channel = $('#n_channel').value;
    st.page = 1;
    view.refresh();
  };
  LOADERS.notifications = () => view.refresh();
  let last;
  await pollDuty(view, 30000, async current => {
    const q = new URLSearchParams({ page: st.page, pageSize: st.pageSize });
    if (st.status) q.set('status', st.status);
    if (st.channel) q.set('channel', st.channel);
    if (last !== q.toString()) {
      if (wrap.contains(document.activeElement)) view.returnTo = position(view);
      wrap.innerHTML = loading();
    }
    last = q.toString();
    try {
      const data = await api('/api/v1/admin/notification-deliveries?' + q);
      if (!current()) return;
      if (!Number.isInteger(data.totalCount) || !Array.isArray(data.items)) throw new Error();
      st.totalCount = data.totalCount;
      const pages = Math.max(1, Math.ceil(data.totalCount / st.pageSize));
      if (st.page > pages) { st.page = pages; return view.refresh(); }
      const failures = data.items.filter(r => r.status === 'failed').length;
      const retry = data.items.filter(r => r.status === 'pending' && r.attemptCount > 0).length;
      repaint(view, () => {
        wrap.innerHTML = `<div class="duty-results" data-results tabindex="-1">本页
          <b class="${failures ? 'text-error' : ''}">失败 ${failures}</b> · 待重试 ${retry}${pagerHtml('notifications', st)}</div>`
          + tableHtml([
            { l: '告警', render: r => esc(r.alertTitle || shortId(r.alertId)) },
            { l: '渠道 / 收件人', render: r => `${esc(L.channel[r.channel] || r.channel)}<span class="sub">${redact(r.recipient)}</span>` },
            { l: '阶段', render: stage },
            { l: '尝试次数', num: true, render: r => esc(r.attemptCount ?? '未知') },
            { l: '最近尝试', render: r => absTime(r.lastAttemptAt) },
            { l: '提交时间', render: r => absTime(r.sentAt) },
            { l: '失败原因', render: r => r.errorMessage ? `<span class="${r.status === 'failed' ? 'text-error' : 'cell-warn'}">${redact(r.errorMessage)}</span>`
              : r.status === 'failed' ? '未提供原因' : '—' }
          ], data.items, { empty: '<div class="empty">当前条件下没有通知投递记录</div>' });
      });
    } catch (e) {
      if (current()) wrap.innerHTML = `<div class="duty-empty" role="alert">投递记录${failure(e)}，请刷新重试</div>`;
    }
  });
}
