import test from 'node:test';
import assert from 'node:assert/strict';
import {watch,ep,runs,id} from './watch-fixture.mjs';

const refresh=p=>p.evaluate(()=>window.LOADERS[location.hash.slice(2)]());
const dialog=p=>p.locator('.modal');
const row=(p,i)=>p.locator('#epList tbody tr').nth(i);
const detail=(p,i=0)=>p.locator('#vwrap [data-action=detail]').nth(i);
const escape=p=>p.keyboard.press('Escape');
const delay=()=>{
  let release, started;
  const entered=new Promise(resolve=>{started=resolve});
  const pending=new Promise(resolve=>{release=resolve});
  return {release,entered,wait:()=>{started();return pending}};
};

test('无采样与已停用不能显示旧的正常与延迟，过旧独立于正常，真实零保留',async t=>{
  const {page:p}=await watch(t);
  assert.doesNotMatch(await row(p,4).innerText(),/正常|53 ms/);
  assert.match(await row(p,4).innerText(),/尚未探测/);
  assert.match(await row(p,2).innerText(),/过旧/);
  assert.doesNotMatch(await row(p,3).innerText(),/正常/);
  assert.match(await row(p,1).innerText(),/0 ms/);
  assert.match(await row(p,0).innerText(),/200,302/);
  assert.match(await row(p,0).innerText(),/超时/);
});

test('客户端读取失败仍保留原关联，编辑提交不解除绑定',async t=>{
  const {page:p,state:s}=await watch(t);
  s.faults.clients=503;
  await refresh(p);
  await p.locator('[data-edit]').first().click();
  assert.equal(await p.locator('#ep_client').inputValue(),id(101));
  await p.locator('[data-ok]').click();
  await dialog(p).waitFor({state:'detached'});
  assert.equal(s.writes[0].body.clientId,id(101));
});

test('试探时更换地址，旧响应不能变成新目标的证据',async t=>{
  const {page:p,state:s}=await watch(t);
  const d=delay();
  s.wait=path=>path===ep+'/try'?d.wait():null;
  await p.locator('[data-edit]').first().click();
  await p.locator('#ep_try').click();
  await d.entered;
  await p.locator('#ep_target').fill('https://new.example.invalid/check');
  d.release();
  await p.locator('#ep_try:enabled').waitFor();
  assert.doesNotMatch(await p.locator('#ep_tryResult').innerText(),/登录入口|通了/);
  assert.equal(s.writes.length,1);
});

test('队列不可读不等于空，保留历史和起止时间',async t=>{
  const {page:p,state:s}=await watch(t,'runs');
  s.faults[runs+'/queue']=503;
  await refresh(p);
  assert.match(await p.locator('#queuewrap').innerText(),/暂不可用/);
  assert.match(await p.locator('#vwrap').innerText(),/结束/);
  assert.equal(await p.locator('#vwrap [data-action=detail]').count(),20);
});

test('只读身份隐藏修改、批次和取消控件',async t=>{
  const {page:p}=await watch(t,'endpoints',1440,['tasks.read','alerts.read']);
  assert.equal(await p.locator('#ep_new,[data-edit],[data-del]').count(),0);
  await p.goto('https://watch.invalid/#/runs');
  await detail(p).click();
  await dialog(p).waitFor();
  assert.equal(await p.locator('[data-run-cancel],[data-action=batch]').count(),0);
});

test('部分失败逐项关联命令回报，失败与跳过分别计数',async t=>{
  const {page:p}=await watch(t,'runs');
  await detail(p,1).click();
  await dialog(p).waitFor();
  const text=await dialog(p).innerText();
  assert.match(text,/跳过 1/);
  assert.match(text,/超时 1/);
  const item=p.locator('[data-unit="'+id(201)+'"]');
  if(!await item.evaluate(e=>e.open)) await item.locator('summary').click();
  assert.match(await item.innerText(),/FILE_MISSING/);
  assert.equal(await item.locator('a[href="#\/tasks\/'+id(301)+'"]').count(),1);
});

const focused=(p,sel)=>p.waitForFunction(sel=>document.activeElement.matches(sel),sel);

for(const width of [1440,2560]) test('末行、筛选、草稿与键盘焦点 '+width,async t=>{
  const {page:p,state:s}=await watch(t,'endpoints',width);
  const last='[data-edit="'+id(8)+'"]';
  await p.locator(last).click();
  await focused(p,'[data-close]');
  await p.keyboard.press('Tab');
  await focused(p,'[data-ok]');
  await p.keyboard.press('Tab');
  await focused(p,'#ep_name');
  await p.keyboard.press('Shift+Tab');
  await focused(p,'[data-ok]');
  await p.locator('#ep_target').fill('draft.invalid');
  await refresh(p);
  assert.equal(await p.locator('#ep_target').inputValue(),'draft.invalid');
  await focused(p,'#ep_target');
  await escape(p);
  await focused(p,last);
  await p.locator('[data-state=down]').click();
  await refresh(p);
  assert.equal(await p.locator('#epList tbody tr').count(),1);
  await p.locator('[data-del]').click();
  await p.locator('[data-close]').click();
  await focused(p,'[data-del]');
  assert.equal(s.writes.length,0);
  await p.goto('https://watch.invalid/#/runs');
  await detail(p,19).click();
  await p.locator('.run-report').waitFor();
  const top=await p.locator('#view').evaluate(e=>e.scrollTop);
  assert.ok(top>0);
  await refresh(p);
  await escape(p);
  await focused(p,'[data-id="'+id(519)+'"]');
  assert.equal(await p.locator('#view').evaluate(e=>e.scrollTop),top);
});

test('权限、未知值、空配置和本次试探的转义',async t=>{
  const {page:p,state:s}=await watch(t);
  s.endpoints[0].lastStatus='other';
  await refresh(p);
  assert.match(await row(p,0).innerText(),/状态未知/);
  await p.locator('[data-edit]').first().click();
  await p.locator('#ep_try').click();
  await p.locator('#ep_tryResult pre').waitFor();
  assert.match(await dialog(p).innerText(),/仅本次/);
  assert.equal(await p.locator('#ep_tryResult strong').count(),0);
  await escape(p);
  s.faults[ep]=403;
  await refresh(p);
  assert.match(await p.locator('#epList').innerText(),/无权限/);
  delete s.faults[ep];
  s.endpoints=[];
  await refresh(p);
  assert.match(await p.locator('#epList').innerText(),/尚未配置/);
});

test('慢请求不覆盖另一执行，历史不可读时队列仍可用，批次保留重试',async t=>{
  const {page:p,state:s}=await watch(t,'runs');
  const d=delay();
  s.wait=path=>path===runs+'/'+id(500)?d.wait():null;
  await detail(p).click();
  await d.entered;
  await detail(p,1).click();
  await dialog(p).waitFor();
  d.release();
  await refresh(p);
  assert.match(await dialog(p).innerText(),/财务日结/);
  await escape(p);
  s.batch={id:id(803),status:'running',totalItems:1,items:[{queueStatus:'running',uploadSessionStatus:'retry_wait'}]};
  await p.locator('[data-action=batch]').first().click();
  await dialog(p).waitFor();
  assert.match(await dialog(p).innerText(),/等待重试/);
  await escape(p);
  s.faults[runs]=503;
  await refresh(p);
  assert.match(await p.locator('#vwrap').innerText(),/暂不可用/);
  assert.match(await p.locator('#queuewrap').innerText(),/等上传名额/);
  await p.locator('#queuewrap button').last().click();
  await dialog(p).waitFor();
  assert.match(await dialog(p).innerText(),/等待执行/);
});

test('执行中长错误展开、焦点与滚动随轮询保留，失败后恢复终态',async t=>{
  const {page:p,state:s}=await watch(t,'runs');
  await detail(p).click();
  await p.locator('[data-run-cancel]').waitFor();
  const step=p.locator('[data-unit="'+id(201)+'"]');
  await step.locator('summary').click();
  await p.locator('[data-unit="'+id(204)+'"] summary').click();
  assert.match(await dialog(p).innerText(),/正在重试读取目录/);
  await step.locator('summary').focus();
  const top=await p.locator('.mbody').evaluate(e=>{e.scrollTop=160;return e.scrollTop});
  assert.ok(top>0);
  s.items[1].message+='新回报';
  await step.locator('p').filter({hasText:'新回报'}).waitFor();
  assert.equal(await step.evaluate(e=>e.open),true);
  assert.equal(await p.locator('.mbody').evaluate(e=>e.scrollTop),top);
  await focused(p,'[data-focus="step-'+id(201)+'"]');
  s.faults[runs+'/'+id(500)]=503;
  await dialog(p).getByText(/上次快照/).waitFor();
  assert.ok(await p.locator('[data-run-cancel]').isDisabled());
  delete s.faults[runs+'/'+id(500)];
  Object.assign(s.history[0],{status:'partial',succeededItems:3});
  await p.locator('[data-run-cancel]').waitFor({state:'detached'});
  assert.match(await dialog(p).innerText(),/部分失败/);
});

test('取消先确认、Esc 无写入、重复确认只提交一次',async t=>{
  const {page:p,state:s}=await watch(t,'runs');
  for(const submit of [false,true]){
    await detail(p).click();
    await p.locator('[data-run-cancel]').click();
    await focused(p,'[data-close]');
    await p.keyboard.press('Shift+Tab');
    await focused(p,'[data-ok]');
    if(submit) await p.locator('[data-ok]').dblclick();
    else await escape(p);
    await focused(p,'[data-focus="history-'+id(500)+'"]');
    if(submit) await p.locator('#vwrap tbody tr').first().getByText('已取消').waitFor();
    assert.equal(s.writes.length,Number(submit));
  }
  assert.equal(s.writes[0].path,runs+'/'+id(500)+'/cancel');
});

test('第二页关联任务返回原执行，保留页码和焦点',async t=>{
  const {page:p}=await watch(t,'runs');
  await p.locator('[data-page-delta="1"]').click();
  const key='[data-focus="history-'+id(521)+'"]';
  await p.locator(key).click();
  await p.locator('.run-step summary').first().click();
  await p.locator('.run-step a[href^="#/tasks/"]').first().click();
  await p.locator('[data-duty=tasks]').waitFor();
  await p.goBack();
  await focused(p,key);
  assert.equal(await p.locator('#vwrap tbody tr').count(),3);
});
