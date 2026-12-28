/* js/views/auth.js —— 登录 / 强制改密（OPEN-ISSUES #2） */
import { store, api, setAccessToken, clearAuth } from '../api.js';
import { App } from '../state.js';
import { $, esc } from '../ui.js';

/* 指纹按 4 位分组（实施方案 U4）。一串 64 位十六进制、比例字体、不分组，
   要拿它和部署记录逐字核对基本保证会看错。复制时给的仍是不带空格的原值。 */
function groupHex(hex, size = 4) {
  const clean = String(hex).replace(/[^0-9a-fA-F]/g, '').toUpperCase();
  return clean.match(new RegExp(`.{1,${size}}`, 'g'))?.join(' ') || '';
}

/* 身份区的内容异步补进来：取不到就整块留空，绝不能因为一个附加信息让人登不上去。
   显示指纹不是装饰——LAN Turnkey 形态下「我连的是不是那台服务器」本来就要人工核对，
   而此前管理网页上没有任何地方看得到它。 */
async function fillServerIdentity() {
  const box = $('#lg_facts');
  let identity;
  try {
    identity = await api('/api/v1/public/server-identity', { noAuth: true });
  } catch (e) {
    return;
  }
  if (!box?.isConnected || !identity) return;

  const rows = [];
  // Secure 形态下 TLS 由 nginx 终结，服务端手里没有证书、指纹为 null。
  // 那时整行不显示——一个空着的指纹栏比没有这一栏更容易被误读成「核对过了」。
  if (identity.fingerprint)
    rows.push(`<dt>服务端指纹</dt><dd class="mono">${esc(groupHex(identity.fingerprint))}</dd>`);
  if (identity.version)
    rows.push(`<dt>版本</dt><dd class="mono">${esc(identity.version)}</dd>`);
  if (!rows.length) return;

  box.innerHTML = rows.join('');
  if (identity.fingerprint)
    $('#lg_hint').textContent = '登录前请核对指纹与部署记录一致。';
}

let passwordChanged = false;

function mountAuth(title, hint, html, action, id, submit) {
  $('#app').innerHTML = `<div class="login-wrap"><div class="login-shell">
    <aside class="login-brand">
      <div class="brand-name"><img src="/assets/brand/backupmonitor-mark.svg" alt="" width="30" height="30">BackupMonitor</div>
      <div class="brand-sub">轻量级集中备份采集与监控</div>
      <dl class="brand-facts" id="lg_facts"></dl>
      <p class="brand-hint" id="lg_hint"></p>
    </aside>
    <form class="login-box" method="post" novalidate>
      <h1>${title}</h1><div class="sub">${hint}</div>
      ${html}
      <div id="${id}_err" role="alert" class="text-error"></div>
      <button class="primary" id="${id}_btn" type="submit">${action}</button>
    </form></div></div>`;
  fillServerIdentity();
  const form = $('.login-box'), error = $(`#${id}_err`), btn = form.querySelector('button');
  const fields = [...form.querySelectorAll('input:not([type=hidden])')];
  fields[0].focus();
  const invalid = (message, field) => {
    error.textContent = message;
    if (field) {
      field.setAttribute('aria-invalid', 'true');
      field.focus();
    }
  };
  form.oninput = e => e.target.removeAttribute('aria-invalid');
  // Enter 与确认按钮共用提交锁，避免自动填充后连续提交。
  form.onkeydown = e => { if (e.key === 'Enter') e.stopPropagation(); };
  form.onsubmit = async e => {
    e.preventDefault();
    if (btn.disabled) return;
    const empty = fields.find(el => !el.value || (el.id === 'lg_user' && !el.value.trim()));
    if (empty) return invalid('请填写' + empty.labels[0].textContent, empty);
    error.textContent = '';
    btn.disabled = true;
    fields.forEach(el => { el.readOnly = true; });
    btn.textContent = id === 'lg' ? '正在登录…' : '正在修改…';
    form.setAttribute('aria-busy', 'true');
    try {
      await submit(form, invalid);
    } catch (err) {
      if (!form.isConnected || err.code === 'SESSION_EXPIRED') return;
      // 不把服务端原始异常、请求内容或身份检查细节带回表单。
      if (id === 'lg') {
        invalid(err.status === 401 ? '用户名或密码错误，请核对后重试。' : '登录未完成，请稍后重试或联系管理员。');
      } else {
        invalid(err.status === 401 ? '当前口令验证失败，请重新输入。'
          : '修改未完成，请核对当前口令和新口令要求后重试。');
      }
    } finally {
      btn.disabled = false;
      btn.textContent = action;
      fields.forEach(el => { el.readOnly = false; });
      form.removeAttribute('aria-busy');
    }
  };
}

function field(id, label, autocomplete, name) {
  return `<div class="frow"><label for="${id}">${label}</label>
    <input id="${id}" name="${name}" type="${autocomplete === 'username' ? 'text' : 'password'}"
      autocomplete="${autocomplete}" aria-describedby="${id.slice(0,2)}_err" required></div>`;
}

export function vLogin() {
  const hint = passwordChanged ? '口令修改成功，请使用新口令重新登录。'
    : App.user ? '会话已过期，请重新登录。' : '使用管理员账号进入控制台';
  passwordChanged = false;
  App.user = null;
  mountAuth('登录管理控制台', hint,
    field('lg_user', '用户名', 'username', 'username') + field('lg_pass', '密码', 'current-password', 'password'),
    '登录', 'lg', async form => {
      const data = await api('/api/v1/auth/login', { method: 'POST', noAuth: true,
        body: { username: $('#lg_user').value.trim(), password: $('#lg_pass').value } });
      if (!form.isConnected) return;
      if (!data?.accessToken || !data.user) throw Error();
      setAccessToken(data.accessToken);
      App.user = data.user;
      if (data.mustChangePassword || data.user.mustChangePassword) {
        store.set('mustChange', '1');
        location.hash = '#/change-password';
      } else {
        store.del('mustChange');
        location.hash = '#/dashboard';
      }
    });
}

export function vChangePassword() {
  const required = App.user?.mustChangePassword || store.get('mustChange') === '1';
  mountAuth('修改登录口令',
    (required ? '必须修改口令后才能继续。' : '') + '新口令至少 12 位，不能与用户名或当前口令相同，请避免常见弱口令。',
    `<input type="hidden" name="username" autocomplete="username" value="${esc(App.user?.username)}">`
      + field('cp_old', '当前口令', 'current-password', 'oldPassword')
      + field('cp_new', '新口令', 'new-password', 'newPassword')
      + field('cp_new2', '确认新口令', 'new-password', 'confirmPassword'),
    '确认修改', 'cp', async (form, invalid) => {
      const oldPassword = $('#cp_old').value, newPassword = $('#cp_new').value;
      if (newPassword !== $('#cp_new2').value) return invalid('两次输入的新口令不一致', $('#cp_new2'));
      if (newPassword.length < 12) return invalid('新口令至少 12 位', $('#cp_new'));
      if (oldPassword === newPassword || newPassword.toLowerCase() === App.user?.username?.toLowerCase())
        return invalid('新口令不能与当前口令或用户名相同', $('#cp_new'));
      const user = App.user;
      await api('/api/v1/auth/change-password', { method: 'POST', body: { oldPassword, newPassword } });
      if (App.user !== user) return;
      clearAuth();
      App.user = null;
      passwordChanged = true;
      location.hash = '#/login';
    });
}
