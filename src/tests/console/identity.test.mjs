import { test } from 'node:test';
import assert from 'node:assert/strict';
import { identityPage, id } from './identity-fixture.mjs';

const tokens='registration-tokens';
const requests=(s,path)=>s.requests.filter(r=>r.path===path);
const waitList=p=>p.waitForSelector('#vwrap tbody,#rt_wrap tbody');
const active=p=>p.evaluate(()=>document.activeElement.id);
const gate=()=>{
  let release;
  const held=new Promise(resolve=>{release=resolve;});
  return {held,release};
};
async function enterLogin(p) {
  await p.fill('#lg_user','demo');
  await p.fill('#lg_pass','模拟输入');
}
async function changeForm(p) {
  await p.fill('#cp_old','模拟输入');
  await p.fill('#cp_new','仅作本地界面输入校验的模拟字段');
  await p.fill('#cp_new2','仅作本地界面输入校验的模拟字段');
}
async function create(p) {
  await p.click('#rt_create');
  await p.fill('[name=name]','演示机房');
  await p.click('.modal [data-ok]');
  await p.waitForSelector('#rt_plain');
}
async function noPlain(p){
  assert.equal(await p.evaluate(()=>{
    const marker='仅供模拟 · 不具备登记能力';
    return [document.documentElement.outerHTML,location.href,JSON.stringify(localStorage),
      JSON.stringify(sessionStorage),JSON.stringify(window.App.state),JSON.stringify(history.state),
      ...Array.from(document.querySelectorAll('input,textarea'),el=>el.value)].some(s=>s.includes(marker));
  }),false);
}

test('审计点击查询读取当前动作，日期按本地自然日并保留服务端倒序',async t=>{
  const {page:p,state:s}=await identityPage(t);
  await waitList(p);
  await p.fill('#f_action','restore');
  await Promise.all([p.waitForResponse(r=>r.url().includes('audit-logs')),p.getByRole('button',{name:'查询',exact:true}).click()]);
  await p.waitForSelector('#vwrap tbody');
  assert.equal(requests(s,'audit-logs').at(-1).q.action,'restore');
  await p.fill('#f_from','2026-12-28');await p.fill('#f_to','2026-12-28');
  await Promise.all([p.waitForResponse(r=>r.url().includes('audit-logs')),p.press('#f_action','Enter')]);
  await p.waitForSelector('#vwrap tbody tr');
  const q=requests(s,'audit-logs').at(-1).q;
  assert.equal(q.from,'2026-12-27T16:00:00.000Z');
  assert.equal(q.to,'2026-12-28T15:59:59.999Z');
  assert.equal(q.sortDescending,'true');
  await p.fill('#f_from','2026-12-29');await p.press('#f_action','Enter');
  assert.equal(await p.locator('#view [role=alert]:visible').count(),1);
});

test('失败记录无变更数据也可核实对象、请求和错误，返回焦点',async t=>{
  const {page:p}=await identityPage(t);await waitList(p);
  const row=p.locator('#vwrap tbody tr').nth(1);
  assert.equal(await row.locator('button').count(),1);
  await row.locator('button').click();await p.waitForSelector('.drawer.open');
  const text=await p.innerText('.drawer.open');
  for(const part of [id(2),id(101),'DEMO-REQUEST-2','CLIENT_OFFLINE','目标客户端离线','192.0.2.2'])assert.ok(text.includes(part),part);
  await p.keyboard.press('Escape');
  assert.equal(await row.locator('button:focus').count(),1);
  assert.ok(p.url().endsWith('#/audit'));
  assert.match(await p.locator('#vwrap tbody tr').nth(3).innerText(),/未知/);
});

test('深链只按审计 ID 匹配，不能选中资源 ID 相同的另一条记录',async t=>{
  const {page:p}=await identityPage(t,'audit/'+id(100));
  await waitList(p);await p.waitForTimeout(250);
  assert.equal(await p.locator('.drawer.open').count(),0);
  assert.match(await p.innerText('#view'),/未找到/);
  await p.evaluate(h=>location.hash=h,'#/audit/'+id(24));
  await p.waitForSelector('.drawer.open');
  assert.ok((await p.innerText('.drawer.open')).includes(id(24)));
});

test('审计慢响应、翻页和草稿互不覆盖',async t=>{
  const {page:p,state:s}=await identityPage(t);
  await waitList(p);
  const g=gate();
  s.wait=(_,q)=>q.result==='success'?g.held:null;
  const late=p.waitForResponse(r=>r.url().includes('result=success'));
  await p.selectOption('#f_result','success');await p.selectOption('#f_result','failure');
  await p.waitForFunction(()=>document.querySelectorAll('#vwrap tbody tr').length===7);
  g.release();await late;await p.waitForTimeout(150);
  assert.equal(await p.locator('#vwrap tbody tr').count(),7);
  await p.selectOption('#f_result','');await p.click('[data-page-delta="1"]:enabled');
  await p.waitForFunction(()=>document.querySelectorAll('#vwrap tbody tr').length===6);
  await p.fill('#f_action','draft');
  await p.evaluate(()=>window.LOADERS.audit());
  assert.equal(await active(p),'f_action');
  assert.equal(await p.inputValue('#f_action'),'draft');
  assert.equal(requests(s,'audit-logs').at(-1).q.page,'2');
});

test('审计变更与失败信息遮蔽敏感字段，保留零值和正常内容',async t=>{
  const {page:p,state:s}=await identityPage(t);
  await waitList(p);
  const marker='fictional-marker';
  Object.assign(s.audits[0],{beforeData:JSON.stringify({nested:[{smtpPassword:marker,webhookUrl:marker}]}),
    afterData:JSON.stringify({token:marker,activeUploads:0,name:'演示组',enabled:false}),
    errorMessage:'token='+marker+' https://demo.invalid/'+marker});
  await p.evaluate(()=>window.LOADERS.audit());
  await p.click('[data-action=detail]');await p.waitForSelector('.drawer.open');
  assert.equal(await p.evaluate(m=>document.documentElement.outerHTML.includes(m),marker),false);
  assert.equal(await p.evaluate(m=>JSON.stringify(window.App.state).includes(m),marker),false);
  const text=await p.innerText('.drawer.open');
  for(const part of ['演示组','false','0','已遮蔽'])assert.ok(text.includes(part));
});

test('登录 Enter 连击只发一次，失败留在表单，不扩大错误信息',async t=>{
  const {page:p,state:s}=await identityPage(t,'login');
  await enterLogin(p);
  const g=gate();s.wait=path=>path==='login'?g.held:null;
  await p.press('#lg_pass','Enter');await p.press('#lg_pass','Enter');
  await p.waitForTimeout(160);g.release();
  await p.waitForSelector('#lg_err [role=alert],#lg_err:visible:not(:empty)');
  assert.equal(s.logins,1);
  assert.equal(await p.getAttribute('#lg_user','autocomplete'),'username');
  assert.equal(await p.getAttribute('#lg_pass','autocomplete'),'current-password');
  assert.equal(await p.isEnabled('#lg_btn'),true);
  assert.equal((await p.innerText('#lg_err')).includes('模拟输入'),false);
});

test('强制改密、校验、Enter 防重、改密成功后重新登录',async t=>{
  const {page:p,state:s}=await identityPage(t,'login');
  s.allowLogin=s.force=true;await enterLogin(p);await p.click('#lg_btn');
  await p.waitForSelector('#cp_new');
  assert.match(await p.innerText('#app'),/必须/);
  await p.evaluate(()=>location.hash='#/audit');await p.waitForURL('**/#/change-password');
  assert.equal(requests(s,'audit-logs').length,0);
  await changeForm(p);
  await p.fill('#cp_new2','不同');await p.click('#cp_btn');
  assert.match(await p.innerText('#app'),/不一致/);assert.equal(s.changes,0);
  await changeForm(p);
  const g=gate();s.wait=path=>path==='change-password'?g.held:null;
  await p.press('#cp_new2','Enter');await p.press('#cp_new2','Enter');g.release();
  await p.waitForSelector('#lg_user');
  assert.equal(s.changes,1);
  assert.equal(await p.evaluate(()=>localStorage.getItem('bm_mustChange')),null);
  assert.match(await p.innerText('#app'),/新口令/);
});

test('已登录会话过期回到登录页，首次打开不误报过期',async t=>{
  const {page:p,state:s}=await identityPage(t);await waitList(p);
  s.expired=true;await p.evaluate(()=>window.LOADERS.audit());
  await p.waitForSelector('#lg_user');assert.match(await p.innerText('#app'),/会话已过期/);
  const other=await identityPage(t,'login');
  assert.doesNotMatch(await other.page.innerText('#app'),/会话已过期/);
});

test('只读用户可核实状态，不能创建或撤销；无权用户不请求列表',async t=>{
  const {page:p,state:s}=await identityPage(t,tokens,1440,['clients.read']);
  await waitList(p);
  assert.equal(await p.locator('#rt_create,[data-action=revoke]').count(),0);
  await p.evaluate(()=>location.hash='#/audit');await p.waitForSelector('#view[data-duty=audit]');
  assert.match(await p.innerText('#view'),/无权限/);
  assert.equal(requests(s,'audit-logs').length,0);
});

test('登记次数用尽、已到期、撤销、部分使用和未知状态按证据分开',async t=>{
  const {page:p}=await identityPage(t,tokens);await waitList(p);
  await p.click('#rt_inactive');await p.waitForFunction(()=>document.querySelectorAll('#rt_wrap tbody tr').length===8);
  const rows=p.locator('#rt_wrap tbody tr');
  for(const [i,word] of ['可用','剩余 3','已过期','次数用尽','已过期','已撤销','未知','已失效'].entries())
    assert.ok((await rows.nth(i).innerText()).includes(word),word);
  assert.doesNotMatch(await rows.nth(7).innerText(),/全部分组/);
});

test('复制失败保留唯一展示窗口，手动关闭后清除，刷新无重看入口',async t=>{
  const {page:p,state:s}=await identityPage(t,tokens);
  s.denyCopy=true;await create(p);
  await p.click('.modal [data-ok]');await p.waitForTimeout(120);
  assert.equal(s.copyCount,1);
  assert.equal(await p.locator('#rt_plain').count(),1);
  assert.match(await p.innerText('.modal'),/手动复制/);
  await p.keyboard.press('Escape');await noPlain(p);
  assert.equal(await active(p),'rt_create');
  await p.reload();await waitList(p);await noPlain(p);
});

test('撤销确认绑定实际对象，取消无写入，重复确认只写一次',async t=>{
  const {page:p,state:s}=await identityPage(t,tokens);await waitList(p);
  const btn=p.locator('[data-action=revoke]').first();
  await btn.click();
  assert.match(await p.innerText('.modal'),/总部新增设备/);
  await p.keyboard.press('Escape');assert.equal(await btn.evaluate(b=>b===document.activeElement),true);
  await btn.click();await p.click('[data-close]');
  assert.equal(s.requests.filter(r=>r.path.endsWith('/revoke')).length,0);
  await btn.click();await p.evaluate(()=>{const b=document.querySelector('[data-ok]');b.click();b.click()});
  await p.waitForFunction(()=>!document.querySelector('#rt_wrap').innerText.includes('总部新增设备'));
  assert.deepEqual(s.requests.filter(r=>r.path.endsWith('/revoke')).map(r=>r.path),[tokens+'/'+id(60)+'/revoke']);
});

async function keyboardLoop(p,first,last){
  await p.focus(first);await p.keyboard.press('Shift+Tab');
  assert.equal(await p.locator(last).evaluate(el=>el===document.activeElement),true);
  await p.keyboard.press('Tab');
  assert.equal(await p.locator(first).evaluate(el=>el===document.activeElement),true);
}

test('注册弹框键盘循环、分组、期限、默认值、有效性、复制和下载入口',async t=>{
  const {page:p,state:s}=await identityPage(t,tokens);
  await p.click('#rt_create');await keyboardLoop(p,'#rt_name','[data-ok]');
  await p.keyboard.press('Escape');assert.equal(await active(p),'rt_create');
  await p.click('#rt_create');
  assert.equal(await p.inputValue('[name=maxUses]'),'1');
  await p.fill('[name=name]','测试登记');
  for(const n of ['0','1.5','10001']){
    await p.fill('[name=maxUses]',n);await p.click('[data-ok]');
    assert.equal(await p.locator('.modal [role=alert]:visible').count(),1);
  }
  await p.fill('[name=maxUses]','3');
  await p.fill('[name=expiresAt]','2026-12-28T09:00');await p.click('[data-ok]');
  assert.equal(s.requests.filter(r=>r.method==='POST'&&r.path===tokens).length,0);
  await p.fill('[name=expiresAt]','2026-12-28T11:30');
  await p.selectOption('#rt_group',id(55));
  await p.evaluate(()=>{const btn=document.querySelector('[data-ok]');btn.click();btn.click()});
  await p.waitForSelector('#rt_plain');
  assert.equal(s.tokens[0].clientGroupId,id(55));
  assert.equal(s.tokens[0].expiresAt,'2026-12-28T03:30:00.000Z');
  assert.equal(s.tokens[0].maxUses,3);
  assert.equal(s.requests.filter(r=>r.method==='POST'&&r.path===tokens).length,1);
  assert.equal(await p.locator('.modal a[download]').count(),4);
  await keyboardLoop(p,'#rt_plain','[data-ok]');
  await p.click('[data-ok]');await p.waitForSelector('#rt_plain',{state:'detached'});
  assert.equal(s.copyCount,1);await noPlain(p);
  assert.equal(await active(p),'rt_create');
});

test('已关闭的慢创建不得重新打开明文，令牌切换到其他模块即清除',async t=>{
  const {page:p,state:s}=await identityPage(t,tokens);
  await waitList(p);
  const g=gate();s.wait=path=>path===tokens?g.held:null;
  await p.click('#rt_create');await p.fill('[name=name]','慢响应');
  const reply=p.waitForResponse(r=>r.request().method()==='POST'&&r.url().endsWith(tokens));
  await p.click('[data-ok]');await p.keyboard.press('Escape');g.release();await reply;
  await p.waitForSelector('#rt_wrap:has-text("慢响应")');
  assert.equal(await p.locator('.modal').count(),0);await noPlain(p);
  await create(p);await p.evaluate(()=>location.hash='#/audit');await p.waitForSelector('#vwrap tbody');
  await noPlain(p);
});

test('慢筛选不回滚注册状态，刷新保留输入；对象失效后撤销确认停止',async t=>{
  const {page:p,state:s}=await identityPage(t,tokens);await waitList(p);
  const g=gate();
  s.wait=(_,q)=>q.includeInactive==='true'?g.held:null;
  const reply=p.waitForResponse(r=>r.url().includes('includeInactive=true'));
  await p.click('#rt_inactive');await p.click('#rt_inactive');await waitList(p);
  g.release();await reply;await p.waitForTimeout(100);
  assert.equal(await p.locator('#rt_wrap tbody tr').count(),4);
  await p.click('#rt_create');await p.fill('[name=name]','分部草稿');
  await p.evaluate(()=>window.LOADERS.registrationTokens());
  assert.equal(await p.inputValue('[name=name]'),'分部草稿');
  assert.equal(await active(p),'rt_name');
  await p.click('[data-close]');
  await p.click('[data-action=revoke]');await keyboardLoop(p,'[data-close]','[data-ok]');
  s.tokens[0].status='revoked';
  await p.evaluate(()=>window.LOADERS.registrationTokens());
  await p.click('[data-ok]');assert.equal(s.requests.some(x=>x.path.endsWith('/revoke')),false);
  assert.match(await p.innerText('.modal'),/已变化/);
});

test('登录必填、普通登录跳转、过期身份服务可缺省',async t=>{
  const {page:p,state:s}=await identityPage(t,'login');
  await p.click('#lg_btn');assert.equal(s.logins,0);
  assert.equal(await active(p),'lg_user');
  s.faults['server-identity']=503;
  await p.reload();await p.waitForSelector('#lg_user');await enterLogin(p);
  s.allowLogin=true;
  await p.press('#lg_user','Enter');await p.waitForURL('**/#/overview');
  assert.equal(s.logins,1);assert.equal(await p.locator('#lg_facts dd').count(),0);
});

test('强制改密校验短口令、相同值、服务端拒绝后允许修改',async t=>{
  const {page:p,state:s}=await identityPage(t,'login');s.force=s.allowLogin=true;
  await enterLogin(p);await p.click('#lg_btn');await p.waitForSelector('#cp_old');
  await changeForm(p);
  await p.fill('#cp_new','短');await p.fill('#cp_new2','短');await p.click('#cp_btn');
  assert.equal(s.changes,0);assert.match(await p.innerText('#app'),/12/);
  await changeForm(p);await p.fill('#cp_old','仅作本地界面输入校验的模拟字段');await p.click('#cp_btn');
  assert.equal(s.changes,0);
  s.faults['change-password']=400;
  await changeForm(p);await p.click('#cp_btn');await p.waitForSelector('#cp_err:has-text("修改未完成")');
  assert.equal(await p.isEnabled('#cp_btn'),true);
  assert.equal(await p.getAttribute('#cp_new','autocomplete'),'new-password');
  assert.doesNotMatch(await p.innerText('#app'),/模拟请求未完成/);
});

test('角色缺权限和请求失败都不能显示为空列表或真实零值',async t=>{
  const {page:p,state:s}=await identityPage(t,'audit',1440,['audit.read']);await waitList(p);
  s.faults['audit-logs']=403;await p.evaluate(()=>window.LOADERS.audit());
  assert.match(await p.innerText('#vwrap'),/无权限/);
  await p.evaluate(()=>location.hash='#/registration-tokens');await p.waitForSelector('#rt_wrap');
  assert.match(await p.innerText('#rt_wrap'),/无权限/);
  assert.equal(requests(s,tokens).length,0);
});

for(const width of [1440,2560]) test(`${width} 长字段、末行点击、抽屉焦点及滚动恢复`,async t=>{
  const {page:p,state:s}=await identityPage(t,'audit',width);await waitList(p);
  const check=async()=>{
    assert.equal(await p.evaluate(()=>[document.body,...document.querySelectorAll('#view,th,td,table,.dbody,.mbody,button,pre')]
      .some(el=>el.clientWidth&&el.scrollWidth>el.clientWidth+1)),false);
  };
  const hit=async btn=>{
    await btn.scrollIntoViewIfNeeded();
    assert.ok(await btn.evaluate(el=>{
      const r=el.getBoundingClientRect();return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
    }));
    await btn.click();
  };
  await check();
  const last=p.locator('#vwrap tbody tr').last().locator('button');
  await hit(last);await p.waitForSelector('.drawer.open');await check();
  const top=await p.locator('#view').evaluate(el=>el.scrollTop);
  await keyboardLoop(p,'.drawer.open [data-dclose]','.drawer.open [data-dclose]');
  await p.keyboard.press('Escape');
  assert.equal(await p.locator('#view').evaluate(el=>el.scrollTop),top);
  assert.equal(await last.evaluate(el=>document.activeElement===el),true);
  s.tokens[0].name='DEMO'.repeat(32);
  await p.evaluate(()=>location.hash='#/registration-tokens');await p.waitForSelector('#rt_wrap tbody');await check();
  await hit(p.locator('[data-action=revoke]').last());
  await check();await p.keyboard.press('Escape');
  assert.equal(await p.locator('[data-action=revoke]:focus').count(),1);
});
