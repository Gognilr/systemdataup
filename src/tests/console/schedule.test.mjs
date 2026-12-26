import test from 'node:test';
import assert from 'node:assert/strict';
import { schedule, browse, id } from './schedule-fixture.mjs';

const action = (p, name, n=0) => p.locator('#vwrap [data-action="'+name+'"]').nth(n);
const ok = p => p.locator('#overlay [data-ok]').click();
const esc = p => p.keyboard.press('Escape');
const modal = p => p.locator('.modal');
const refresh = p => p.evaluate(async()=>document.querySelector('#view').refresh());
const deferred = () => { let release; const promise = new Promise(r=>{ release=r; }); return {promise,release}; };

test('预检确认可以撤回，焦点循环，多账套分别给出下发、排队、跳过、失败与缺报', async t=>{
  const {page:p,state:s}=await schedule(t);
  const button=action(p,'backup-now');
  await button.click();
  await modal(p).waitFor();
  assert.equal(s.writes.length,0);
  assert.ok((await modal(p).innerText()).includes(s.tasks[0].sourcePath));
  await p.keyboard.press('Shift+Tab');
  assert.ok(await p.locator('[data-ok]:focus').count());
  await p.keyboard.press('Tab');
  assert.ok(await p.locator('[data-close]:focus').count());
  await esc(p);
  assert.ok(await button.evaluate(b=>b===document.activeElement));
  await button.dblclick();
  await ok(p);
  await p.getByText('结算',{exact:true}).waitFor();
  for(const term of ['已下发','等待上传','跳过','失败','没有结果']) assert.ok((await modal(p).innerText()).includes(term),term);
  assert.equal(s.writes.length,1);
});

test('客户端搜索变化立即撤销旧选择，旧请求不能回填',async t=>{
  const {page:p,state:s}=await schedule(t);
  await p.locator('[data-action=create]').click();
  await p.locator('.picker-item').first().click();
  const d=deferred();
  s.wait=(_,q)=>q.keyword==='生产'?d.promise:null;
  await p.locator('.picker-input').fill('生产');
  assert.ok(await p.locator('[data-ok]').isDisabled());
  await p.waitForTimeout(320);
  await p.locator('.picker-input').fill('采购');
  await p.locator('.picker-item').filter({hasText:'采购'}).click();
  d.release();
  await ok(p);
  assert.match(await modal(p).innerText(),/采购中心/);
});

test('计划日期使用所属时区，停用、未知、未配置、最近部分失败及手动触发',async t=>{
  const {page:p,state:s}=await schedule(t,2560,undefined,'plans');
  const text=await p.locator('#vwrap').innerText();
  assert.match(text,/America\/New_York/);
  assert.match(text,/12-26 23:30/);
  for(const term of ['财务中心','停用','未知','未配置']) assert.ok(text.includes(term),term);
  await p.getByText('部分失败',{exact:true}).first().waitFor();
  await action(p,'trigger').click();
  assert.match(await modal(p).innerText(),/符合 2.*跳过 1/);
  await p.locator('[data-close]').click();
  assert.equal(s.writes.length,0);
  await action(p,'trigger').click();
  await ok(p);
  await p.getByText(/执行详情：/).waitFor();
  assert.equal(s.writes.length,1);
});

test('批量操作明确计数，撤回无写入，双击只排队一次',async t=>{
  const {page:p,state:s}=await schedule(t);
  for(const i of [1,3]) await p.locator('[data-sel="'+id(i)+'"]').check();
  const batch=p.locator('[data-batch-index="0"]');
  await batch.click();
  await modal(p).waitFor();
  assert.match(await modal(p).innerText(),/符合 1.*跳过 1/);
  await esc(p);
  assert.equal(s.writes.length,0);
  await batch.dblclick();
  await ok(p);
  await p.waitForTimeout(250);
  assert.deepEqual(s.writes.map(x=>x.path),['backup-tasks/batch-precheck']);
});

test('空目录与低置信度，换目录后预演未返回不可确认',async t=>{
  const {page:p,state:s}=await schedule(t);
  await browse(p);
  assert.match(await modal(p).innerText(),/空的/);
  await p.locator('[data-act=confirm-dir]').click();
  await p.locator('[data-act=back-browse]').waitFor();
  assert.equal(await p.locator('[data-act=accept]').count(),0);
  s.proposal={confidence:95,summary:'账套',recognizerType:'subdirectory_units',requiredFileCandidates:[{pattern:'*.bak'}],preview:{units:[]}};
  await p.locator('[data-act=back-browse]').click();
  await p.locator('[data-act=confirm-dir]').click();
  const d=deferred();
  s.wait=path=>path==='recognizer/preview'?d.promise:null;
  await p.locator('[data-required]').check();
  assert.ok(await p.locator('[data-act=accept]').isDisabled());
  d.release();
  await p.locator('[data-act=accept]:enabled').waitFor();
});

for (const width of [1440,2560]) {
  test(width+' 末行菜单命中、滚动与草稿刷新、跨页返回、排序和筛选',async t=>{
    const {page:p,state:s}=await schedule(t,width);
    const last=p.locator('tbody tr').last();
    const menu=last.locator('summary');
    await menu.click();
    const del=last.locator('[data-action=del]');
    await del.click({trial:true});
    await del.focus();
    await esc(p);
    assert.ok(await menu.evaluate(el=>el===document.activeElement));
    const edit=last.locator('[data-action=edit]');
    await edit.click();
    const input=p.locator('[name=name]');
    await input.fill('草稿待核对');
    const top=await p.locator('#view').evaluate(el=>el.scrollTop);
    await refresh(p);
    assert.equal(await input.inputValue(),'草稿待核对');
    assert.ok(await input.evaluate(el=>el===document.activeElement));
    await esc(p);
    assert.equal(await p.locator('#view').evaluate(el=>el.scrollTop),top);
    assert.ok(await edit.evaluate(el=>el===document.activeElement));
    await p.locator('[data-page-delta="1"]').click();
    await p.locator('[data-sel="'+id(23)+'"]').waitFor();
    await action(p,'detail').click();
    await p.locator('.drawer.open').waitFor();
    await esc(p);
    assert.ok(await action(p,'detail').evaluate(el=>el===document.activeElement));
    await p.locator('[data-sort-column=name]').click();
    await p.locator('[data-sel="'+id(1)+'"]').waitFor();
    await p.locator('#f_mode').selectOption('manual');
    await p.waitForFunction(()=>document.querySelectorAll('#vwrap tbody tr').length===1);
    assert.equal(s.queries.at(-1).q.taskMode,'manual');
    assert.equal(s.queries.at(-1).q.sortBy,'name');
    assert.equal(await p.evaluate(()=>[document.body,document.querySelector('#view')].some(el=>el.scrollWidth>el.clientWidth+1)),false);
  });
}

test('慢详情与跨对象编辑，保存保留版本、路径、原始参数和计划接管前 cron',async t=>{
  const {page:p,state:s}=await schedule(t);
  const d=deferred();
  s.wait=path=>path.endsWith(id(1))?d.promise:null;
  s.tasks[1].scanSchedule='0 4 * * *';
  await action(p,'detail').click();
  await action(p,'edit',1).click();
  await p.locator('[name=name]').fill('编辑二');
  d.release();
  await p.waitForTimeout(200);
  assert.equal(await p.locator('.drawer').count(),0);
  await ok(p);
  await modal(p).waitFor({state:'detached'});
  const [{body,path}]=s.writes;
  assert.equal(path,'backup-tasks/'+id(2));
  assert.equal(body.name,'编辑二');
  assert.equal(body.sourcePath,s.tasks[1].sourcePath);
  assert.equal(body.rowVersion,7);
  assert.equal(body.scanSchedule,s.tasks[1].scanSchedule);
  assert.equal(JSON.parse(body.recognizerConfig).keep,true);
});

test('离线提示与忙碌强制重试只针对受阻候选，已下发项不重发',async t=>{
  const {page:p,state:s}=await schedule(t);
  await action(p,'backup-now',1).click();
  assert.match(await modal(p).innerText(),/离线/);
  await p.locator('[data-close]').click();
  s.clients[0].runtimeState='uploading';
  s.fault=(path,body)=>path.endsWith('/upload')&&body.candidateBackupSetId===id(303)&&!body.force?'CLIENT_BUSY':null;
  await action(p,'backup-now',4).click();
  assert.match(await modal(p).innerText(),/上传中/);
  await ok(p);
  await p.locator('[data-force]').click();
  await p.getByText(/本次新下发上传/).waitFor();
  assert.deepEqual(s.writes.filter(x=>x.path.endsWith('/upload')).map(x=>x.body),[
    {candidateBackupSetId:id(300),force:false},{candidateBackupSetId:id(303),force:false},
    {candidateBackupSetId:id(303),force:true}]);
});

test('计划选择器跨 200 项、同名计划不可抢选，调序和草稿随刷新保留',async t=>{
  const {page:p,state:s}=await schedule(t,1440,undefined,'plans');
  s.plans[1].name=s.plans[0].name;
  for(let i=24;i<=201;i++) s.tasks.push({...s.tasks[8],id:id(500+i)});
  await action(p,'edit').click();
  await p.locator('[data-pick="'+id(701)+'"]').waitFor({state:'attached'});
  assert.ok(await p.locator('[data-pick="'+id(4)+'"]').isDisabled());
  await p.locator('[data-move="0"][data-dir="1"]').click();
  await p.locator('[name=name]').fill('跨日');
  await refresh(p);
  await ok(p);
  await modal(p).waitFor({state:'detached'});
  assert.deepEqual(s.writes[0].body.taskIds,[id(2),id(1),id(3)]);
  assert.equal(s.writes[0].body.name,'跨日');
  assert.equal(s.writes[0].body.timezone,'America/New_York');
});

test('只读账号没有管理和执行入口，清单读取失败不当作空记录',async t=>{
  const {page:p,state:s}=await schedule(t,1440,['tasks.read']);
  s.fault=path=>path.endsWith('/latest')?'UNAVAILABLE':null;
  await action(p,'detail').click();
  await p.locator('.drawer.open').waitFor();
  assert.match(await p.locator('.drawer').innerText(),/暂不可用/);
  assert.equal(await p.locator('[data-action=create],[data-action=edit],[data-action=backup-now]').count(),0);
  await esc(p);
  await p.locator('.duty-title a').click();
  await action(p,'history').waitFor();
  assert.equal(await p.locator('[data-action=create],[data-action=trigger],[data-action=edit]').count(),0);
  assert.deepEqual(s.writes,[]);
});


test('向导带入通配精确路径，修改必需项后保留业务单元层级和原始规则',async t=>{
  const {page:p,state:s}=await schedule(t);
  const path='D:\\归档\\*\\*';
  s.proposal={confidence:95,sourcePath:path,suggestedApplicationName:'总账',recognizerType:'subdirectory_units',
    recognizerConfig:'{"keep":true,"businessUnitDepth":2}',summary:'每个目录独立核对',requiredFileCandidates:[{pattern:'*.bak'}],
    preview:{units:[{businessUnit:'总部',status:'passed',totalFiles:1,totalBytes:2048}],passedCount:1,capturedAt:s.cmd.createdAt}};
  await browse(p);
  await p.locator('[data-act=confirm-dir]').click();
  await p.locator('[data-required]').check();
  await p.locator('[data-act=accept]').click();
  assert.equal(await p.locator('[name=sourcePath]').inputValue(),path);
  await p.locator('[name=name]').fill('');
  await ok(p);
  assert.equal(s.writes.filter(x=>x.path==='backup-tasks').length,0);
  await p.locator('[name=name]').fill('新建总账');
  await ok(p);
  await modal(p).waitFor({state:'detached'});
  const task=s.writes.find(x=>x.path==='backup-tasks').body;
  assert.equal(task.clientId,s.clients[0].id);
  assert.equal(task.sourcePath,path);
  assert.equal(task.taskMode,'automatic');
  assert.equal(task.enabled,true);
  const cfg=JSON.parse(task.recognizerConfig);
  assert.equal(cfg.businessUnitDepth,2);
  assert.equal(cfg.keep,true);
  assert.deepEqual(cfg.requiredFiles,['*.bak']);
});

test('识别测试迟到回包不能改写另一个任务的表单',async t=>{
  const {page:p,state:s}=await schedule(t);
  const d=deferred();
  s.wait=path=>path.includes('/commands/')?d.promise:null;
  await p.locator('.act-menu summary').first().click();
  await action(p,'test-recognition').click();
  await modal(p).waitFor();
  await p.waitForTimeout(2200);
  await esc(p);
  await action(p,'edit',1).click();
  await p.locator('[name=name]').fill('另一任务');
  d.release();
  await p.waitForTimeout(300);
  assert.ok(s.queries.some(x=>x.path.endsWith('/commands/'+s.cmd.commandId)));
  assert.equal(await p.locator('[name=name]').inputValue(),'另一任务');
});

test('新建计划保留默认时区时间，至少选一个任务且每周必须选日期',async t=>{
  const {page:p,state:s}=await schedule(t,1440,undefined,'plans');
  await p.locator('[data-action=create]').click();
  await p.locator('[name=name]').fill('周一备份');
  await p.locator('[data-pick]').first().waitFor({state:'attached'});
  await ok(p);
  assert.equal(s.writes.length,0);
  await p.locator('[data-pick="'+id(10)+'"]').check();
  await p.locator('[name=scheduleKind]').selectOption('weekly');
  await ok(p);
  assert.equal(s.writes.length,0);
  await p.locator('[data-day="1"]').check();
  await ok(p);
  await modal(p).waitFor({state:'detached'});
  assert.deepEqual(s.writes[0].body,{name:'周一备份',enabled:true,notifyOnFinish:false,scheduleKind:'weekly',
    runAt:'02:00',daysOfWeek:[1],timezone:'Asia/Shanghai',maxConcurrent:1,itemTimeoutMinutes:240,taskIds:[id(10)]});
});

test('计划部分失败但缺少结束时间时，不可显示进行中或伪造零值',async t=>{
  const {page:p}=await schedule(t,1440,undefined,'plans');
  await action(p,'history').click();
  await p.locator('.modal [data-action=run]').click();
  await p.getByText(/执行详情：/).waitFor();
  const text=await modal(p).innerText();
  assert.match(text,/部分失败/);
  assert.doesNotMatch(text,/进行中/);
  assert.match(text,/结束时间未知/);
  assert.match(text,/并发度\s+未知/);
  await p.locator('.modal details summary').click();
  assert.match(await modal(p).innerText(),/没有结果 1/);
});
