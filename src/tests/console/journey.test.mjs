import { test } from 'node:test';
import assert from 'node:assert/strict';
import { journey } from './journey-fixture.mjs';
import { archive, id } from './archive-fixture.mjs';
import { schedule } from './schedule-fixture.mjs';
import { identityPage } from './identity-fixture.mjs';

const focused = l => l.evaluate(el => el === document.activeElement);
const top = p => p.locator('#view').evaluate(el => el.scrollTop);
const settled = p => p.waitForFunction(() => !document.querySelector('[data-refresh][aria-busy=true]'));
async function openCommands(p) {
  await p.locator('.topbar-command').click();
  await p.locator('#commandInput:focus').waitFor();
}

for (const width of [1440, 2560]) {
  test('概览往返待办与告警，按原入口归还焦点 ' + width, async t => {
    const { page:p } = await journey(t, width);
    const todo = p.locator('[data-panel=queue] a[href="#/todo"]');
    await todo.click();
    await p.click('#todoWrap a[href="#/alerts"]');
    await p.locator('#alertRows tbody').waitFor();
    await p.goBack();
    const link = p.locator('#todoWrap a[href="#/alerts"]');
    await p.locator('#todoWrap [data-row-key]').first().waitFor();
    assert.ok(await focused(link));
    await p.goBack();
    await todo.waitFor();
    assert.ok(await focused(todo));
    const alert = p.locator('.overview-action').nth(1);
    await alert.click();
    await p.locator('.drawer.open .dbody [data-action]').first().waitFor();
    assert.match(await p.innerText('.dbody'), /归档卷空间不足 · 2/);
    await p.goBack();
    await alert.waitFor();
    assert.ok(await focused(alert));
    assert.equal(await p.locator('.drawer.open').count(), 0);
  });

  test('概览资源表返回保留展开、滚动及同一客户端 ' + width, async t => {
    const { page:p } = await journey(t, width);
    const last = p.locator('[data-key=resources] tbody a').last();
    await p.click('[data-key=resources] > summary');
    await last.focus();
    const y = await top(p);
    if (width === 1440) assert.ok(y > 0);
    await last.click();
    await p.locator('.runtime-shell').waitFor();
    assert.match(await p.innerText('#clientDetail'), /FIN-DB-12/);
    await p.goBack();
    await p.locator('.dashboard-statusbar').waitFor();
    assert.ok(await last.isVisible());
    assert.equal(await top(p), y);
    assert.ok(await focused(last));
  });

  test('传输和客户端往返，偏好跨路由与重载保留 ' + width, async t => {
    const { page:p } = await journey(t, width, 'transfers');
    const link = p.locator('#transferRows a').first();
    await link.waitFor();
    assert.equal(await p.locator('nav a').count(), 16);
    assert.equal(await p.locator('html').getAttribute('data-theme'), 'light');
    for (const button of ['#themeBtn','#densityBtn','#sidebarToggle']) await p.click(button);
    await link.click();
    await p.locator('.runtime-shell').waitFor();
    await p.goBack();
    await link.waitFor();
    assert.ok(await focused(link));
    await p.reload();
    await link.waitFor();
    assert.equal(await p.locator('html').getAttribute('data-theme'), 'dark');
    assert.equal(await p.locator('html').getAttribute('data-density'), 'comfortable');
    assert.equal(await p.locator('#sidebarToggle').getAttribute('aria-expanded'), 'false');
    await p.click('#sidebarToggle');
    assert.equal(await p.locator('#sidebarToggle').getAttribute('aria-expanded'), 'true');
  });

  test('任务进入计划查看执行详情，关闭和后退各回到发起操作 ' + width, async t => {
    const { page:p, state } = await schedule(t, width);
    const link = p.locator('#view a[href="#/plans"]');
    await link.click();
    const run = p.locator('[data-action=run]').first();
    await run.click();
    await p.locator('.modal details').first().waitFor();
    assert.ok(state.queries.some(q => q.path === 'execution-runs/' + state.run.id));
    await p.keyboard.press('Escape');
    assert.ok(await focused(run));
    await p.goBack();
    // 后退时哈希先变，旧计划表仍可见。等任务列表完成渲染再检查焦点。
    await p.locator('#view[data-duty="tasks"] #vwrap tbody').waitFor();
    assert.ok(await focused(link));
  });

  test('备份集关联恢复请求往返保持版本、请求和滚动位置 ' + width, async t => {
    const { page:p, state } = await archive(t, 'backups', { width });
    await p.locator('.bsgroup').first().waitFor();
    await p.click('#f_group');
    const version = p.locator('#vwrap a[href="#/backups/' + id(2) + '"]');
    await version.click();
    const request = p.locator('#archive-recent a[href="#/restores/' + id(102) + '"]');
    await request.focus();
    const y = await top(p);
    await request.click();
    await p.locator('.drawer.open').getByText(state.requests[1].purpose, { exact:false }).first().waitFor();
    await p.goBack();
    await request.waitFor();
    assert.ok(await focused(request));
    assert.equal(await top(p), y);
    await p.goBack();
    await version.waitFor();
    assert.ok(await focused(version));
  });
}

test('命令面板首尾 Tab 循环，Esc 归还触发按钮，键盘确认实际聚焦项', async t => {
  const { page:p } = await journey(t);
  await openCommands(p);
  await p.keyboard.press('Shift+Tab');
  assert.ok(await focused(p.locator('.command-item').last()));
  await p.keyboard.press('Tab');
  assert.ok(await focused(p.locator('#commandInput')));
  await p.keyboard.press('Escape');
  assert.ok(await focused(p.locator('.topbar-command')));
  await openCommands(p);
  await p.locator('.command-item').nth(1).focus();
  await p.keyboard.press('Enter');
  await p.waitForURL('**/#/transfers');
});

test('切换查询立即废弃旧项，等待期间 Enter 不跳转，超长主机名不挤掉来源', async t => {
  const { page:p, clients } = await journey(t);
  clients[0].hostname = 'FIN-' + 'W'.repeat(170);
  await openCommands(p);
  await p.fill('#commandInput','FIN-');
  const result = p.locator('.command-item').filter({hasText:'财务分机 1'}).first();
  await result.waitFor();
  await p.fill('#commandInput','未命中');
  await p.keyboard.press('Enter');
  assert.ok(await p.locator('#commandInput').isVisible());
  await p.getByText('没有匹配结果').waitFor();
  await p.fill('#commandInput','FIN-');
  await result.waitFor();
  assert.ok(await result.locator('small').isVisible());
  assert.ok(await p.locator('#commandResults').evaluate(el => el.scrollWidth === el.clientWidth));
});

test('命令搜索遵守读取权限，查询出错与没有匹配分开显示', async t => {
  const { page:p, calls } = await journey(t);
  await p.evaluate(() => { window.App.user.permissions = ['clients.read']; });
  await p.route('**/admin/clients?*', r => r.fulfill({ status:503, json:{ success:false } }));
  await openCommands(p);
  await p.fill('#commandInput','未命中');
  await p.locator('#commandResults').getByText(/暂不可用/).waitFor();
  assert.ok(!calls.includes('backup-tasks') && !calls.includes('backups'));
  assert.doesNotMatch(await p.innerText('#commandResults'), /没有匹配/);
});

test('抽屉中 Enter 只操作当前按钮，不能再次触发背景列表行', async t => {
  const { page:p } = await schedule(t);
  const detail = p.locator('#vwrap [data-action=detail]').first();
  await detail.click();
  await p.locator('.drawer.open').waitFor();
  await p.locator('.drawer [data-dclose]').press('Enter');
  assert.equal(await p.locator('.drawer.open').count(), 0);
  assert.ok(await focused(detail));
});

test('任务抽屉上方命令面板的 Esc 只关闭最上层', async t => {
  const { page:p } = await schedule(t);
  await p.locator('#vwrap [data-action=detail]').first().click();
  await p.locator('.drawer.open').waitFor();
  await p.keyboard.press('Control+k');
  await p.locator('#commandInput:focus').waitFor();
  await p.keyboard.press('Escape');
  assert.ok(await p.locator('.drawer.open').isVisible());
  assert.ok(await focused(p.locator('[data-dclose]')));
});

test('隐藏时暂停已经排定的轮询，恢复时只刷新一次且不抢输入焦点', async t => {
  const { page:p } = await journey(t, 1440, 'alerts');
  await p.locator('#alertRows tbody').waitFor();
  await settled(p);
  await p.fill('#f_keyword','草稿');
  await p.clock.install();
  const change = value => p.evaluate(state => {
    Object.defineProperty(document,'visibilityState',{ configurable:true, value:state });
    document.dispatchEvent(new Event('visibilitychange'));
  }, value);
  await p.evaluate(async () => {
    window.ticks = 0;
    const { schedulePoll } = await import('/js/app.js');
    schedulePoll('alerts', () => { window.ticks++; return window.LOADERS.alerts(); }, 5000);
  });
  await change('hidden');
  await p.clock.fastForward(6000);
  assert.equal(await p.evaluate(() => window.ticks), 0);
  await change('visible');
  await change('visible');
  await settled(p);
  assert.equal(await p.evaluate(() => window.ticks), 1);
  assert.equal(await p.inputValue('#f_keyword'), '草稿');
  assert.ok(await focused(p.locator('#f_keyword')));
});

test('会话失效时命令面板随登录路由关闭，不遮挡登录表单', async t => {
  const { page:p, state } = await identityPage(t);
  await p.locator('#vwrap tbody').waitFor();
  await openCommands(p);
  state.expired = true;
  await p.fill('#commandInput','演示');
  await p.locator('#lg_user').waitFor();
  assert.equal(await p.locator('#commandInput').isVisible(), false);
  assert.ok(await focused(p.locator('#lg_user')));
});

test('慢查询晚于下一次输入和关闭，不能回填新面板', async t => {
  const { page:p } = await journey(t);
  let release;
  const gate = new Promise(r => { release = r; });
  await p.route('**/admin/clients?*keyword=slow', async route => {
    await gate;
    await route.fulfill({ json:{ success:true, data:{ items:[{id:id(1), hostname:'旧记录'}] } } });
  });
  await openCommands(p);
  const start = p.waitForRequest('**/admin/clients?*keyword=slow');
  await p.fill('#commandInput','slow');
  await start;
  await p.keyboard.press('Escape');
  await openCommands(p);
  const end = p.waitForResponse('**/admin/clients?*keyword=slow');
  release();
  await end;
  await p.fill('#commandInput','FIN-DB-12');
  await p.locator('.command-item').filter({hasText:'财务分机 12'}).waitFor();
  assert.doesNotMatch(await p.innerText('#commandResults'), /旧记录/);
  await p.keyboard.press('Enter');
  await p.locator('.runtime-shell').waitFor();
  assert.match(await p.innerText('#clientDetail'), /FIN-DB-12/);
});

test('重新激活早于原定时点也立即刷新，离开页面则丢弃旧轮询', async t => {
  const { page:p } = await journey(t);
  await p.locator('.dashboard-statusbar').waitFor();
  await p.evaluate(async () => {
    const { schedulePoll } = await import('/js/app.js');
    window.ticks = 0;
    window.change = state => {
      Object.defineProperty(document,'visibilityState',{ configurable:true, value:state });
      document.dispatchEvent(new Event('visibilitychange'));
    };
    schedulePoll('overview', () => window.ticks++, 60000);
    window.change('hidden');
    window.change('visible');
  });
  assert.equal(await p.evaluate(() => window.ticks), 1);
  await p.evaluate(async () => {
    window.change('hidden');
    const { schedulePoll } = await import('/js/app.js');
    schedulePoll('overview', () => window.ticks++, 60000);
    location.hash = '#/alerts';
  });
  await p.locator('#alertRows tbody').waitFor();
  await p.evaluate(() => window.change('visible'));
  assert.equal(await p.evaluate(() => window.ticks), 1);
});

test('登录页面不会被控制台命令面板遮住', async t => {
  const { page:p } = await identityPage(t, 'login');
  await p.keyboard.press('Control+k');
  assert.equal(await p.locator('#commandInput').isVisible(), false);
});
