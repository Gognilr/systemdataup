import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dispatchPage, id } from './dispatch-fixture.mjs';

const log='notifications/deliveries', settings='notification-settings', upgrades='agent-upgrades';
const pick=async(p,...ids)=>{
  if(await p.locator('#ug_new').count()) await p.click('#ug_new');
  for(const n of ids) await p.click(`.picker-item[data-v="${id(n)}"]`);
  await p.waitForFunction(()=>document.querySelector('#ug_sha').value.length===64);
};
const settled=p=>p.waitForFunction(()=>!document.querySelector('[data-refresh][aria-busy=true]'));
const focus=p=>p.evaluate(()=>document.activeElement.id);
const gate=()=>{
  let release;
  const hold=new Promise(r=>release=r);
  return {hold,release};
};
const dialog=async(p,button)=>{
  await p.click(button);
  await p.waitForSelector('.modal [data-ok]:enabled');
  assert.ok(await p.locator('[data-close]:focus').count());
  await p.keyboard.press('Shift+Tab');
  assert.ok(await p.locator('[data-ok]:focus').count());
  await p.keyboard.press('Tab');
  assert.ok(await p.locator('[data-close]:focus').count());
};

test('投递按尝试和提交证据分层，不能截断失败原因或暴露地址',async t=>{
  const {page:p,state}=await dispatchPage(t,log);
  await p.waitForSelector('#nwrap tbody');
  const body=await p.innerText('#nwrap');
  for(const word of ['排队','待重试','已提交','无送达回执','失败','HTTP 429','SMTP 550']) assert.ok(body.includes(word),word);
  assert.doesNotMatch(body,/已送达|发送成功/);
  state.deliveries[0].errorMessage='超时'.repeat(44)+' 请复核收件人 https://demo.invalid/?token=hidden';
  state.deliveries[0].recipient='https://demo.invalid/?key=hidden';
  state.deliveries[1].attemptCount=null;
  await p.click('#n_query');await settled(p);
  assert.match(await p.innerText('#nwrap'),/请复核收件人/);
  assert.doesNotMatch(await p.innerHTML('#nwrap'),/hidden/);
  assert.match(await p.locator('#nwrap tbody tr').nth(1).innerText(),/未知/);
});

test('投递慢响应不覆盖新筛选，翻页、末行和路由返回保留上下文',async t=>{
  const {page:p,state}=await dispatchPage(t,log);
  await p.waitForSelector('#nwrap tbody');
  const g=gate();
  state.wait=(_,q)=>q.status==='sent'?g.hold:null;
  const late=p.waitForResponse(r=>r.url().includes('status=sent'));
  await p.selectOption('#n_status','sent');
  await p.selectOption('#n_status','failed');
  await p.waitForFunction(()=>document.querySelectorAll('#nwrap tbody tr').length===4);
  g.release();await late;await p.waitForTimeout(120);
  assert.equal(await p.locator('#nwrap tbody tr').count(),4);
  await p.selectOption('#n_channel','wecom');await p.waitForSelector('#nwrap .empty');
  await p.selectOption('#n_channel','');await p.selectOption('#n_status','');
  await p.click('[data-page-delta="1"]:enabled');
  await p.waitForFunction(()=>document.querySelectorAll('#nwrap tbody tr').length===6);
  await p.click('a[href="#/notifications/settings"][role=tab]');await p.waitForSelector('#n_save');
  await p.goBack();await p.waitForSelector('#nwrap tbody');
  assert.equal(await p.locator('#nwrap tbody tr').count(),6);
});

test('试发仅表示通道受理，保存留空保留原值，新凭据清空后再次保存保持不变',async t=>{
  const {page:p,state}=await dispatchPage(t);
  await p.click('#n_email_test');
  await p.waitForSelector('text=/无送达回执/');
  assert.equal(state.writes[0].body.email.smtpPassword,'__UNCHANGED__');
  await p.fill('#n_ding_url','https://demo.invalid/robot');
  await p.click('#n_save');
  await p.waitForFunction(()=>document.querySelector('#n_ding_url').value==='');
  assert.equal(state.writes[1].body.dingtalk.webhookUrl,'https://demo.invalid/robot');
  await p.click('#n_ding_test');await p.waitForSelector('#n_ding_test:enabled');
  await p.click('#n_save');await p.waitForSelector('#n_save:enabled');
  assert.equal(state.writes[2].body.webhookUrl,'__UNCHANGED__');
  const saved=state.writes[3].body;
  assert.equal(saved.wecom.webhookUrl,'__UNCHANGED__');
  assert.equal(saved.dingtalk.webhookUrl,'__UNCHANGED__');
  assert.deepEqual(saved.email.filter.excludedCategories,['cpu']);
});

test('拦截手输掩码，保存和试发都不发送，独立保存阈值和零点快报',async t=>{
  const {page:p,state}=await dispatchPage(t);
  for(const mask of ['********','••••••','__UNCHANGED__']){
    await p.fill('#n_email_pass',mask);await p.click('#n_save');await p.click('#n_email_test');
  }
  assert.equal(state.writes.length,0);
  await p.fill('#dg_hour','0');await p.click('#dg_save');
  await p.fill('#th_cpu','96');await p.click('#th_save');
  await p.waitForSelector('#th_save:enabled');
  assert.equal(state.digest.hour,0);assert.equal(state.thresholds.clientCpuPercent,96);
});

test('升级明细分离 Agent、执行器、最后通信、离线及下发后版本不符',async t=>{
  const {page:p}=await dispatchPage(t,'upgrades');
  await p.click('[data-ug-detail]');
  await p.waitForSelector('.drawer.open tbody');
  const text=await p.innerText('.drawer.open');
  for(const word of ['执行器落后','最后通信','等待重新上线','版本不符','下载','安装','等待本批','09:59']) assert.ok(text.includes(word),word);
  await p.keyboard.press('Escape');
  assert.ok(await p.locator('[data-ug-detail]:focus').count());
  await p.locator('[data-ug-detail]').nth(1).click();await p.waitForSelector('.drawer.open tbody');
  const mixed=await p.innerText('.drawer.open');
  for(const word of ['已回报回退','回退未证实','未下发','失败 2']) assert.ok(mixed.includes(word),word);
  await p.keyboard.press('Escape');
  await p.locator('[data-ug-detail]').last().click();await p.waitForSelector('.drawer.open tbody');
  assert.match(await p.innerText('.drawer.open'),/版本未回报/);
  assert.doesNotMatch(await p.innerText('.drawer.open'),/全部完成|已升级/);
});

test('批量核对受限对象，Esc 和取消无写入，双击只产生一次指令',async t=>{
  const {page:p,state}=await dispatchPage(t,'upgrades');
  await pick(p,1,2,7,8);
  await dialog(p,'#ug_btn');
  const text=await p.innerText('.modal');
  for(const word of ['已禁用','已注销','离线','1,5,0','2.4.0','DEMO-01']) assert.ok(text.includes(word),word);
  await p.keyboard.press('Escape');assert.equal(await focus(p),'ug_btn');
  await dialog(p,'#ug_btn');await p.click('[data-close]');
  assert.equal(state.writes.length,0);
  await dialog(p,'#ug_btn');
  await p.evaluate(()=>{const b=document.querySelector('[data-ok]');b.click();b.click()});
  await p.waitForSelector('#ug_result tbody');
  assert.equal(state.writes.length,1);
  assert.equal(await focus(p),'ug_btn');
  const req=state.writes[0];
  assert.equal(req.path,upgrades);assert.deepEqual(req.body.clientIds,[id(1),id(2)]);
  assert.equal(req.body.batchPlan,null);assert.equal(req.body.packageSha256,state.pkg.packageSha256);
  assert.match(await p.innerText('#ug_result'),/待.*回报/);
});

test('停止后续批次需确认，取消不会撤回已发指令，末行可操作',async t=>{
  const {page:p,state}=await dispatchPage(t,'upgrades');
  await dialog(p,'[data-ug-cancel]');
  assert.match(await p.innerText('.modal'),/无法撤回/);
  await p.keyboard.press('Escape');
  assert.equal(state.writes.length,0);
  assert.ok(await p.locator('[data-ug-cancel]:focus').count());
  await dialog(p,'[data-ug-cancel]');await p.click('[data-ok]');
  await p.waitForSelector('[data-ug-cancel]',{state:'detached'});
  assert.deepEqual(state.writes.map(r=>r.path),[upgrades+'/'+id(20)+'/cancel']);
  await p.locator('[data-ug-detail]').last().click();
  await p.waitForSelector('.drawer.open tbody');
});

test('无权限不请求通知设置、升级列表或客户端',async t=>{
  const {page:p,state}=await dispatchPage(t,'notifications/settings',1440,['alerts.read']);
  await p.waitForSelector('#notificationBody');
  assert.match(await p.innerText('#notificationBody'),/无权限/);
  await p.evaluate(()=>location.hash='#/upgrades');await p.waitForSelector('#view[data-duty=upgrades]');
  assert.match(await p.innerText('#view'),/无权限/);
  assert.ok(!state.queries.some(x=>[settings,upgrades,'clients'].includes(x.path)));
});

test('保存中修改不被回包覆盖，切换标签保留通知和快报草稿；初次留空传 null',async t=>{
  const {page:p,state}=await dispatchPage(t);
  await p.waitForSelector('#dg_hour');
  const g=gate();
  state.wait=path=>path===settings?g.hold:null;
  await p.fill('#n_email_pass','example.invalid');
  await p.fill('#dg_hour','12');
  await p.click('#n_save');await p.fill('#n_email_pass','later.invalid');
  await p.click('a[role=tab][href="#/notifications/deliveries"]');await p.waitForSelector('#nwrap tbody');
  g.release();
  await p.click('a[role=tab][href="#/notifications/settings"]');await p.waitForSelector('#n_save:enabled');
  assert.equal(await p.inputValue('#n_email_pass'),'later.invalid');
  assert.equal(await p.inputValue('#dg_hour'),'12');
  assert.equal(state.writes[0].body.dingtalk.webhookUrl,null);
  assert.doesNotMatch(await p.innerHTML('#notificationBody'),/later\.invalid|example\.invalid\/robot/);
});

test('慢包信息保留手动清空，刷新及折叠保留升级草稿、选择与焦点',async t=>{
  const {page:p,state}=await dispatchPage(t,'upgrades');
  const g=gate();
  state.wait=path=>path===upgrades+'/package'?g.hold:null;
  await p.click('#ug_new');await p.click('.picker-item');
  await p.fill('#ug_ver','2.5.0');await p.fill('#ug_ver','');await p.fill('#ug_note','分部');
  g.release();await p.waitForSelector('#ug_pkg:text("保留")');
  assert.equal(await p.inputValue('#ug_ver'),'');
  await p.evaluate(()=>document.querySelector('[data-refresh]').click());await settled(p);
  assert.equal(await focus(p),'ug_note');
  await p.click('#ug_new');await p.click('#ug_new');
  assert.equal(await p.inputValue('#ug_note'),'分部');
  assert.equal(await p.locator('.picker-chip').count(),1);
  await p.fill('#ug_ver','2.5.0');await p.fill('#ug_sha','bad');await p.click('#ug_btn');
  assert.equal(state.writes.length,0);
});

test('A → B → A 慢批次与过期响应不可覆盖选中新对象；客户端无权限单独展示',async t=>{
  const {page:p,state}=await dispatchPage(t,'upgrades');
  await p.waitForSelector('#ug_focus tbody');
  const g=gate();
  state.wait=path=>path===upgrades+'/'+id(21)?g.hold:null;
  const late=p.waitForResponse(r=>r.url().endsWith(id(21)));
  await p.locator('[data-ug-select]').nth(1).click();
  state.faults['clients/'+id(1)]=403;
  await p.locator('[data-ug-select]').first().click();
  await p.waitForSelector('#ug_focus tbody');g.release();await late;await p.waitForTimeout(100);
  assert.match(await p.innerText('#ug_focus'),/无权限/);
  assert.doesNotMatch(await p.innerText('#ug_focus'),/回报回退/);
  await p.locator('[data-ug-detail]').nth(1).click();
  await p.waitForSelector('.drawer.open tbody');
  await p.keyboard.press('Tab');assert.ok(await p.locator('[data-dclose]:focus').count());
  await p.keyboard.press('Shift+Tab');assert.ok(await p.locator('[data-dclose]:focus').count());
  await p.keyboard.press('Escape');
  assert.equal(await p.locator('[data-ug-detail]:focus').getAttribute('data-ug-detail'),id(21));
});

test('复核时全部受限和查无此人不可提交；无读取权限仍能查服务端记录',async t=>{
  const {page:p,state}=await dispatchPage(t,'upgrades');
  await pick(p,1,8);state.faults['clients/'+id(1)]=404;
  await p.click('#ug_btn');await p.waitForSelector('.modal tbody');
  assert.equal(await p.isDisabled('[data-ok]'),true);
  assert.match(await p.innerText('.modal'),/拟下发 0/);
  assert.deepEqual(state.writes,[]);
  const other=await dispatchPage(t,'upgrades',1440,['clients.manage']);
  await other.page.waitForSelector('#ug_focus tbody');
  assert.equal(await other.page.locator('#ug_new').count(),0);
  assert.equal(other.state.queries.some(r=>r.path.startsWith('clients')),false);
  assert.match(await other.page.innerText('#ug_focus'),/无权限/);
});

test('通知提交失败、升级读取失败和空态分开；停止请求在途不重复写入',async t=>{
  const {page:p,state}=await dispatchPage(t);
  state.faults[settings+'/test-webhook']=400;
  await p.click('#n_wecom_test');await p.waitForSelector('#n_wecom_result:text("试发失败")');
  assert.equal(state.writes[0].body.webhookUrl,'__UNCHANGED__');
  state.faults[upgrades]=503;
  await p.evaluate(()=>location.hash='#/upgrades');await p.waitForSelector('#ug_list [role=alert]');
  delete state.faults[upgrades];
  const rows=state.rollouts;state.rollouts=[];await p.click('[data-refresh]');await settled(p);
  assert.match(await p.innerText('#ug_list'),/还没有/);
  state.rollouts=rows;await p.click('[data-refresh]');await settled(p);
  const g=gate();state.wait=path=>path.endsWith('/cancel')?g.hold:null;
  await dialog(p,'[data-ug-cancel]');await p.click('[data-ok]');
  await p.click('[data-ug-cancel]');
  assert.equal(await p.locator('.modal').count(),0);
  g.release();await p.waitForSelector('[data-ug-cancel]',{state:'detached'});
  assert.equal(state.writes.length,2);
});

for(const width of [1440,2560]) test(`${width} 实际点击、长字段、翻组与末行滚动返回`,async t=>{
  const {page:p,state}=await dispatchPage(t,'upgrades',width);
  const check=async()=>{
    assert.deepEqual(await p.evaluate(()=>[document.body,...document.querySelectorAll('#view,table,td,th,.dbody,.mbody')]
      .filter(el=>el.clientWidth&&el.scrollWidth>el.clientWidth+1).map(el=>el.tagName)),[]);
  };
  await p.waitForSelector('#ug_focus tbody');await check();
  const hit=await p.locator('[data-ug-cancel]').evaluate(el=>{
    const r=el.getBoundingClientRect();return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
  });
  assert.equal(hit,true);
  const first=state.rollouts[0];
  first.targets.push(...state.clients.slice(4).map(c=>({...first.targets[0],clientId:c.id,displayName:c.displayName})));
  first.totalCount=8;first.note='长备注'.repeat(30);
  state.clients[0].updaterVersion='2.3.0+'+'a'.repeat(40);
  for(let i=0;i<16;i++) state.rollouts.push({...state.rollouts[1],id:id(30+i)});
  await p.click('[data-refresh]');await settled(p);await check();
  await p.click('[data-focus=next]');await p.waitForSelector('#ug_focus:has-text("历史节点")');
  await p.click('[data-focus=prev]');await p.waitForSelector('#ug_focus:has-text("财务主库")');
  const last=p.locator('[data-ug-detail]').last();
  await last.click();await p.waitForSelector('.drawer.open tbody');await check();
  const top=await p.locator('#view').evaluate(el=>el.scrollTop);
  await p.keyboard.press('Escape');
  assert.equal(await p.locator('#view').evaluate(el=>el.scrollTop),top);
  assert.equal(await p.locator('[data-ug-detail]:focus').getAttribute('data-ug-detail'),id(45));
  await p.evaluate(()=>location.hash='#/notifications/deliveries');
  await p.waitForSelector('#nwrap tbody');await check();
});
