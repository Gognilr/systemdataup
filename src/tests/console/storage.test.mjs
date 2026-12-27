import test from 'node:test';
import assert from 'node:assert/strict';
import { storagePage, storage, policies, id, gib } from './storage-fixture.mjs';

const dialog = p => p.locator('.modal');
const action = (p, name) => p.locator('[data-action="' + name + '"]');
const ok = p => dialog(p).locator('[data-ok]');
const refresh = p => p.evaluate(() => window.LOADERS[location.hash.slice(2)]());
const escape = p => p.keyboard.press('Escape');
const focused = (p, selector) => p.waitForFunction(sel => document.activeElement.matches(sel), selector);

test('分卷容量与全库逻辑量分开，回收站按状态汇总', async t => {
  const {page:p} = await storagePage(t);
  assert.equal(await p.locator('[role=meter]').count(), 2);
  await p.getByText('42 GiB',{exact:true}).waitFor();
  const text = await p.locator('#storageBody').innerText();
  assert.match(text, /97\.3%/);
  assert.match(text, /31%/);
  assert.match(text, /1\.45 TiB/);
  assert.match(text, /42 GiB/);
  assert.match(text, /目录实占/);
});

test('上一级选中后子目录读取失败，确认不能回填旧值', async t => {
  const {page:p,state:s} = await storagePage(t);
  await p.click('[data-pick=st_repo]');
  await p.locator('#dpick_new').waitFor();
  s.faults[storage+'/browse']=403;
  await p.locator('[data-dact=open]').first().click();
  await dialog(p).getByText(/模拟读取失败|无权限|无法读取/).first().waitFor();
  assert.ok(await ok(p).isDisabled());
});

test('仅按周期保留的策略进入编辑仍不填最近份数', async t => {
  const {page:p} = await storagePage(t,'retention');
  await action(p,'edit').nth(1).click();
  assert.equal(await p.locator('[name=keepLastCount]').inputValue(), '');
});

test('回收站期限为零必须拦截，不能替换成七天后提交', async t => {
  const {page:p,state:s} = await storagePage(t,'retention');
  await action(p,'edit').first().click();
  await p.fill('[name=recycleBinDays]','0');
  await ok(p).click();
  await p.waitForTimeout(150);
  assert.equal(s.writes.length,0);
  assert.equal(await p.locator('[name=recycleBinDays]').inputValue(),'0');
});

test('只读角色不能修改策略', async t => {
  const {page:p} = await storagePage(t,'retention',1440,['backups.read']);
  for(const name of ['create','edit','del','setdefault']) assert.equal(await action(p,name).count(),0);
});

test('敏感导出先确认，撤回无写入', async t => {
  const {page:p,state:s} = await storagePage(t);
  await p.click('#cb_export');
  await p.waitForTimeout(120);
  assert.equal(s.writes.length,0);
  assert.match(await dialog(p).innerText(),/配置备份/);
  await escape(p);
  assert.equal(s.writes.length,0);
});

function delayed() {
  let release, notify;
  const entered = new Promise(resolve => { notify = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  return {entered, release, wait: () => { notify(); return gate; }};
}

test('真实零、满盘、非法容量、缺失和过旧的报表卷不会相互替代', async t => {
  const {page:p,state:s} = await storagePage(t);
  s.settings.repository.freeBytes = 0;
  s.settings.staging.freeBytes = s.settings.staging.totalBytes;
  s.capacity.measuredAt = '2026-12-26T01:00:00Z';
  s.capacity.repositoryBytes = 0;
  s.groups = [];
  await refresh(p);
  await p.getByText(/报表卷采样过旧/).waitFor();
  assert.match(await p.locator('#logical').innerText(),/0 B/);
  assert.match(await p.locator('#repoVolume').innerText(),/已满.*剩余 0 B/);
  assert.equal(await p.locator('#stageVolume [role=meter]').getAttribute('aria-valuenow'),'0');
  assert.equal(await p.locator('#recycle').innerText(),'0 B');
  s.settings.repository.totalBytes = null;
  s.settings.staging.freeBytes = 501*gib;
  await refresh(p);
  assert.match(await p.locator('#repoVolume').innerText(),/未知/);
  assert.match(await p.locator('#stageVolume').innerText(),/异常/);
  assert.equal(await p.locator('[role=meter]').count(),0);
  s.settings.repository.totalBytes = gib;
  s.settings.repository.freeBytes = 1;
  await refresh(p);
  assert.match(await p.locator('#repoVolume').innerText(),/<100%/);
});

test('缺读取权限不访问受限统计，存储无权限不展示敏感操作', async t => {
  const {page:p,state:s} = await storagePage(t,'settings',1440,['system.manage']);
  await p.locator('#st_save').waitFor();
  assert.equal(await p.locator('#logical').innerText(),'无权限');
  assert.equal(await p.locator('#recycle').innerText(),'无权限');
  assert.ok(!s.queries.some(r=>['backups/groups','reports/task-summary'].includes(r.path)));
  s.faults[storage] = 403;
  await refresh(p);
  assert.match(await p.locator('#storageBody').innerText(),/无权限/);
  assert.equal(await p.locator('#cb_export,#cb_download,#rv_save,#st_save').count(),0);
});

test('回收站完整读取跨页分组，读失败和重复键不能部分合计', async t => {
  const {page:p,state:s} = await storagePage(t);
  s.groups = Array.from({length:201},(_,i)=>({clientId:id(600),taskId:id(900+i),totalBytes:gib}));
  await refresh(p);
  await p.getByText('201 GiB',{exact:true}).waitFor();
  s.groups[200].taskId=id(900);
  await refresh(p);
  await p.locator('#recycle').getByText('暂不可用').waitFor();
  s.faults['backups/groups']=403;
  await refresh(p);
  await p.locator('#recycle').getByText('无权限').waitFor();
});

test('在途锁定限制路径，上限独立保存。另一表单的草稿保留', async t => {
  const {page:p,state:s} = await storagePage(t);
  s.settings.inFlightUploads = 2;
  s.settings.activeUploads = 0;
  await refresh(p);
  for (const sel of ['#st_repo','#st_stage','[data-pick=st_stage]']) assert.ok(await p.locator(sel).isDisabled());
  await p.fill('#rv_interval','48');
  await p.fill('#st_limit','65');
  await p.click('#st_save');
  assert.equal(s.writes.length,0);
  await p.fill('#st_limit','6');
  await p.click('#st_save');
  await p.locator('#stStatus').getByText(/已回读/).waitFor();
  assert.deepEqual(s.writes[0].body,{repositoryPath:'D:\\Repository',stagingPath:null,maxConcurrentUploadsTotal:6});
  assert.equal(await p.inputValue('#rv_interval'),'48');
  assert.match(await p.locator('#uploadUsage').innerText(),/0 \/ 6/);
  await p.uncheck('#rv_enabled');
  await p.click('#rv_save');
  await escape(p);
  await focused(p,'#rv_save');
  assert.equal(s.writes.length,1);
  await p.click('#rv_save');
  await ok(p).click();
  await p.locator('#rvStatus').getByText(/已回读/).waitFor();
  assert.deepEqual(s.writes[1].body,{enabled:false,intervalHours:48,batchSize:1});
});

test('修改路径取消、保存冲突与回读差异，保留路径清空和上限留空语义', async t => {
  const {page:p,state:s} = await storagePage(t);
  await p.fill('#st_repo','');
  await p.fill('#st_limit','');
  await p.click('#st_save');
  await escape(p);
  await focused(p,'#st_save');
  assert.equal(s.writes.length,0);
  s.faults['PUT '+storage]=409;
  await p.click('#st_save');
  await ok(p).click();
  await p.getByText(/保存失败/).waitFor();
  assert.equal(await p.inputValue('#st_repo'),'');
  assert.deepEqual(s.writes[0].body,{repositoryPath:null,stagingPath:null,maxConcurrentUploadsTotal:null});
  delete s.faults['PUT '+storage];
  s.ignoreSave = true;
  await p.click('#st_save');
  await ok(p).click();
  await p.getByText(/回读与提交值不同/).waitFor();
  assert.equal(await p.inputValue('#st_repo'),'D:\\Repository');
  s.ignoreSave=false;
  await p.fill('#st_repo','\\\\demo-nas\\share\\archive');
  await p.click('#st_save');
  await ok(p).click();
  await p.locator('#repoPath').getByText('\\\\demo-nas\\share\\archive',{exact:true}).waitFor();
  assert.equal(s.writes.length,3);
});

test('慢刷新、目录切换、草稿和回读失败', async t => {
  const {page:p,state:s} = await storagePage(t);
  const d=delayed();
  s.wait=path=>path===storage ? d.wait() : null;
  const old=refresh(p);
  await d.entered;
  await p.fill('#st_repo','E:\\Draft');
  s.wait=null;
  s.settings.maxConcurrentUploadsTotal=12;
  await refresh(p);
  s.settings.maxConcurrentUploadsTotal=9;
  d.release();
  await old;
  await focused(p,'#st_repo');
  assert.equal(await p.inputValue('#st_limit'),'12');
  assert.equal(await p.inputValue('#st_repo'),'E:\\Draft');
  const next=delayed();
  s.wait=path=>path===storage+'/browse' ? next.wait() : null;
  await p.click('[data-pick=st_repo]');
  await next.entered;
  await escape(p);
  s.wait=null;
  await p.click('[data-pick=st_stage]');
  await p.locator('[data-dact=select]').last().click();
  await p.fill('#dpick_new','新目录');
  next.release();
  await ok(p).click();
  assert.equal(await p.inputValue('#st_stage'),'D:\\Repository\\长期存放\\新目录');
  assert.equal(await p.inputValue('#st_repo'),'E:\\Draft');
  s.faults['GET '+storage]=503;
  await p.click('#st_save');
  await ok(p).click();
  await p.getByText(/已提交，回读失败/).waitFor();
  assert.ok(await p.locator('#st_save').isDisabled());
  delete s.faults['GET '+storage];
  await refresh(p);
  assert.ok(await p.locator('#st_save').isEnabled());
});

test('一次性领取可撤回，敏感失败信息不写入页面', async t => {
  const {page:p,state:s} = await storagePage(t);
  s.config.lastRemoteExport={status:'failed',errorMessage:'DEMO_PRIVATE_ERROR'};
  await refresh(p);
  assert.doesNotMatch(await p.locator('#cfgBackupCard').innerText(),/DEMO_PRIVATE_ERROR/);
  await p.click('#cb_download');
  await focused(p,'[data-close]');
  await p.keyboard.press('Shift+Tab');
  await focused(p,'[data-ok]');
  await p.keyboard.press('Tab');
  await focused(p,'[data-close]');
  await p.click('[data-close]');
  await focused(p,'#cb_download');
  assert.equal(s.writes.length,0);
});

test('显式绑定与跟随默认逐个核对，停用任务和读取失败可区分', async t => {
  const {page:p,state:s} = await storagePage(t,'retention');
  await action(p,'scope').first().click();
  await dialog(p).getByText(/已确认 4 个适用任务/).waitFor();
  assert.equal(await dialog(p).locator('tbody tr').count(),4);
  assert.equal(await dialog(p).getByText('跟随默认',{exact:true}).count(),2);
  assert.match(await dialog(p).innerText(),/停用/);
  await escape(p);
  s.faults['backup-tasks/'+id(54)]=403;
  await action(p,'scope').first().click();
  await dialog(p).getByText(/1 个任务未能核对/).waitFor();
  assert.equal(await dialog(p).locator('tbody tr').count(),3);
  await escape(p);
  await action(p,'scope').nth(1).click();
  await dialog(p).getByText('审计备份',{exact:true}).waitFor();
  assert.equal(await dialog(p).locator('tbody tr').count(),1);
  assert.equal(s.writes.length,0);
});

test('策略保存失败保留草稿，修改其他字段不覆盖周期规则，冲突不可提交', async t => {
  const {page:p,state:s} = await storagePage(t,'retention');
  const path=policies+'/'+id(2);
  await action(p,'edit').nth(1).click();
  await p.fill('[name=name]','改名后的周归档');
  await refresh(p);
  await focused(p,'[name=name]');
  s.faults['PUT '+path]=409;
  await ok(p).click();
  await p.locator('[data-ok]:enabled').waitFor();
  assert.equal(await p.inputValue('[name=name]'),'改名后的周归档');
  assert.deepEqual(s.writes[0].body,{name:'改名后的周归档',keepLastCount:null,keepWeeklyCount:4,
    keepMonthlyCount:null,keepYearlyCount:3,minimumRetentionDays:0,recycleBinDays:14});
  delete s.faults['PUT '+path];
  s.items[1].keepWeeklyCount=6;
  await ok(p).click();
  await p.getByText(/策略或适用范围已变化/).waitFor();
  assert.equal(s.writes.length,1);
  await escape(p);
  await refresh(p);
  await action(p,'edit').nth(1).click();
  await p.fill('[name=name]','核对后修改');
  await ok(p).click();
  await dialog(p).waitFor({state:'detached'});
  assert.equal(s.writes[1].body.keepWeeklyCount,6);
  assert.match(await p.locator('#vwrap').innerText(),/核对后修改/);
});

test('新建策略拒绝空规则和非整数，提交后回读，支持切换默认策略', async t => {
  const {page:p,state:s} = await storagePage(t,'retention');
  await action(p,'create').click();
  await p.fill('[name=name]','新规则');
  assert.equal(await p.inputValue('[name=keepLastCount]'),'7');
  await p.fill('[name=keepLastCount]','');
  await ok(p).click();
  await p.fill('[name=keepWeeklyCount]','1.2');
  await ok(p).click();
  assert.equal(s.writes.length,0);
  await p.fill('[name=keepWeeklyCount]','4');
  await ok(p).click();
  await dialog(p).waitFor({state:'detached'});
  assert.equal(s.writes[0].body.keepWeeklyCount,4);
  assert.equal(s.writes[0].body.keepLastCount,null);
  await action(p,'setdefault').last().click();
  assert.match(await dialog(p).innerText(),/新规则/);
  await escape(p);
  assert.equal(s.writes.length,1);
  await action(p,'setdefault').last().click();
  await ok(p).click();
  await p.locator('.policy-intro h2').getByText(/新规则/).waitFor();
  assert.equal(s.writes[1].path,policies+'/'+id(99)+'/set-default');
});

for (const width of [1440,2560]) test('末行命中、保护规则、焦点和取消删除 '+width, async t => {
  const {page:p,state:s} = await storagePage(t,'retention',width);
  assert.equal(await p.locator('#vwrap tbody tr').first().getByText('删除',{exact:true}).isDisabled(),true);
  await p.locator('[data-rules] summary').click();
  await refresh(p);
  assert.match(await p.locator('#vwrap').innerText(),/保留锁/);
  assert.match(await p.locator('#vwrap').innerText(),/无清理预览/);
  const key='[data-action=del][data-id="'+id(12)+'"]';
  await p.click(key);
  const top=await p.locator('#view').evaluate(e=>e.scrollTop);
  assert.match(await dialog(p).innerText(),/历史测试策略/);
  await p.keyboard.press('Shift+Tab');
  await focused(p,'[data-ok]');
  await p.keyboard.press('Tab');
  await focused(p,'[data-close]');
  await escape(p);
  await focused(p,key);
  assert.equal(await p.locator('#view').evaluate(e=>e.scrollTop),top);
  assert.equal(s.writes.length,0);
  await p.click(key);
  await ok(p).dblclick();
  await p.locator(key).waitFor({state:'detached'});
  assert.equal(s.writes.length,1);
  assert.equal(s.writes[0].method,'DELETE');
  assert.equal(s.writes[0].path,policies+'/'+id(12));
  assert.equal(await p.locator('#view').evaluate(e=>e.scrollWidth>e.clientWidth),false);
});

test('跨任务返回原策略，迟到的任务范围不能覆盖另一个策略', async t => {
  const {page:p,state:s} = await storagePage(t,'retention');
  const d=delayed();
  s.wait=path=>path==='backup-tasks/'+id(50)?d.wait():null;
  await action(p,'scope').first().click();
  await d.entered;
  await escape(p);
  s.wait=null;
  await action(p,'scope').nth(1).click();
  await dialog(p).getByText('审计备份',{exact:true}).waitFor();
  d.release();
  await refresh(p);
  assert.equal(await dialog(p).locator('tbody tr').count(),1);
  await dialog(p).getByText('审计备份',{exact:true}).click();
  await p.locator('[data-duty=tasks]').waitFor();
  await p.goBack();
  await focused(p,'[data-action=scope][data-id="'+id(2)+'"]');
});

test('只读清单与失败状态，管理员在途变更会锁定路径草稿', async t => {
  const {page:p,state:s} = await storagePage(t);
  await p.fill('#st_repo','F:\\Draft');
  s.settings.inFlightUploads=3;
  await refresh(p);
  assert.ok(await p.locator('#st_save').isDisabled());
  assert.equal(await p.inputValue('#st_repo'),'F:\\Draft');
  await p.click('#st_reset');
  assert.equal(await p.inputValue('#st_repo'),'D:\\Repository');
  assert.ok(await p.locator('#st_save').isEnabled());
  await p.goto('https://storage.invalid/#/retention');
  await action(p,'edit').first().waitFor();
  s.faults[policies]=503;
  await refresh(p);
  assert.match(await p.locator('#vwrap').innerText(),/暂不可用/);
  assert.equal(await action(p,'edit').count(),0);
  delete s.faults[policies];
  s.items=[];
  await refresh(p);
  assert.match(await p.locator('#vwrap').innerText(),/暂无保留策略/);
  assert.equal(s.writes.length,0);
});
