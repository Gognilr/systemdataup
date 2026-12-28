import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const www = new URL('../../src/BackupMonitor.Api/wwwroot/', import.meta.url);
const origin = 'https://schedule.invalid';
export const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const at = '2026-12-26T01:45:00Z';
const rights = ['tasks.read','tasks.manage','tasks.precheck','tasks.upload','clients.read','clients.manage','operations.batch','policies.read'];
export async function schedule(t, width = 1440, permissions = rights, start = 'tasks') {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width, height: width === 1440 ? 900 : 1440 },
    deviceScaleFactor: 1, timezoneId: 'Asia/Shanghai', locale: 'zh-CN', reducedMotion: 'reduce' });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  t.after(async () => { await browser.close(); assert.deepEqual(errors, []); });
  const clients = ['财务中心','生产一线','采购中心','华东仓库'].map((displayName,i) => ({
    displayName, hostname:['FIN-02','MES-01','ERP-03','WMS-04'][i], id:id(i+100),
    status:i===1?'offline':'online', agentVersion:'1.2.0' }));
  const tasks = Array.from({length:23},(_,i)=>{
    const j=i%4, c=clients[j];
    return {id:id(i+1), name:['财务账套','生产工单','采购合同','库存流水'][j]+' · '+String(i+1).padStart(2,'0'),
      clientId:c.id, clientHostname:c.hostname, clientDisplayName:c.displayName, rowVersion:7, configVersion:2,
      applicationName:['U8','MES','ERP','WMS'][j], sourcePath:'D:\\归档\\'+c.hostname+'\\年度数据\\*\\*',
      recognizerType:'subdirectory_units', recognizerConfig:'{"keep":true}', importanceLevel:j?'normal':'high',
      enabled:i!==2, taskMode:i===3?'paused':i===4?'manual':'automatic', lastPrecheckStatus:['passed','required_file_missing',null,'no_new_backup'][j],
      lastSuccessAt:j===2?null:'2026-12-25T18:00:00Z',lastScanAt:at,scheduleTimezone:'Asia/Shanghai',
      planName:i<3?'夜间归档':null, planId:i<3?id(200):null };
  });
  const plans=['夜间归档','周末归档','季度核对','新建排程'].map((name,i)=>({
    id:id(200+i),name,enabled:i!==1,timezone:i?'Asia/Shanghai':'America/New_York',scheduleKind:i?'daily':'weekly',
    daysOfWeek:[5,6],runAt:i?'02:00':'23:30', maxConcurrent:i===1?2:1,itemTimeoutMinutes:240,
    nextRunAt:i?null:'2026-12-27T04:30:00Z',lastRunAt:i?null:at,items:tasks.slice(i*3,i===3?9:i*3+3).map((x,k)=>({
      taskId:x.id,taskName:x.name,clientId:x.clientId,clientName:x.clientDisplayName,taskEnabled:x.enabled,sortOrder:k }))}));
  const units=['总部','销售','研发','分公司','结算'];
  const candidates=['passed','required_file_missing','no_new_backup','passed'].map((status,i)=>({
    businessUnit:units[i],candidateBackupSetId:id(300+i),status,uploadState:i===0?'dispatched':i===3?'queued':null }));
  const cmd={commandId:id(80),status:'succeeded',createdAt:at,completedAt:at,resultPayload:JSON.stringify({units,candidates})};
  const run={id:id(90),planId:id(200),kind:'backup_plan',createdAt:at,status:'partial',succeededItems:1,failedItems:1,totalItems:3,
    items:plans[0].items.map((x,i)=>({...x,id:id(400+i),status:['succeeded','failed','skipped'][i],commandId:i?null:id(80)}))};
  const state={tasks,plans,clients,cmd,run,writes:[],queries:[],snapshot:{root:'D:\\归档',entries:[],maxDepth:4},
    proposal:{confidence:0,evidence:['目录中没有匹配的文件']}};
  await page.route('**/*', async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin) return route.abort();
    if(!url.pathname.startsWith('/api/')){
      const file=new URL(url.pathname.slice(1)||'index.html',www);
      return file.href.startsWith(www.href)?route.fulfill({path:fileURLToPath(file)}):route.abort();
    }
    const path=url.pathname.split('/').slice(4).join('/'), q=Object.fromEntries(url.searchParams);
    const send=data=>route.fulfill({json:{success:true,data}});
    const fail=(code,status=409)=>route.fulfill({status,json:{success:false,error:{code,message:code}}});
    const paged=list=>send({items:list.slice((q.page-1)*q.pageSize,q.page*q.pageSize),totalCount:list.length});
    if(path==='me') return req.headers().authorization?send({displayName:'演示管理员',permissions}):fail('unauthorized',401);
    if(path==='refresh') return send({accessToken:'fixture'});
    if(path==='server-identity') return send({version:'1.0'});
    const [resource,key,op]=path.split('/');
    const task=tasks.find(x=>x.id===key),plan=plans.find(x=>x.id===key);
    const write=req.method()!=='GET', body=req.postData()?req.postDataJSON():null;
    (write?state.writes:state.queries).push({path,q,body});
    if(state.wait) await state.wait(path,q);
    const fault=state.fault?.(path,body);
    if(fault) return fail(fault);
    if(write){
      if(op==='test-recognition') return send({operationId:cmd.commandId,status:'accepted'});
      if(op==='trigger') return send({...run,status:'pending'});
      if(key==='batch-precheck') return send({queuedTasks:1,skippedTasks:1,maxConcurrent:2});
      if(key==='infer') return send(state.proposal);
      if(key==='preview') return send(state.proposal.preview);
      if(resource==='backup-tasks'&&!op) return send({...task,id:key||id(99),...body});
      return send({commandId:cmd.commandId,status:'accepted'});
    }
    if(resource==='clients'){
      if(key==='browse') return send({status:'succeeded',snapshot:state.snapshot});
      return key?send(clients.find(x=>x.id===key)):paged(clients.filter(c=>c.displayName.includes(q.keyword||'')));
    }
    if(resource==='backup-tasks'){
      if(key==='commands'||op==='precheck') return send(cmd);
      return key?send(task):paged(tasks.filter(x=>!q.taskMode||x.taskMode===q.taskMode));
    }
    if(resource==='backup-plans') return op==='runs'?paged(key===run.planId?[run]:[]):send(key?plan:plans);
    if(resource==='execution-runs') return send(run);
    if(resource==='retention-policies') return send([]);
    return fail('missing',404);
  });
  await page.clock.setFixedTime(new Date('2026-12-26T02:00:00Z'));
  await page.goto(origin+'/#/'+start);
  await page.locator('#vwrap tbody').waitFor();
  return {page,state};
}

export async function browse(page) {
  await page.locator('[data-action=create]').first().click();
  await page.locator('.picker-item').first().click();
  await page.locator('[data-ok]').click();
  await page.locator('[value=browse]').waitFor();
  await page.locator('[data-ok]').click();
  await page.locator('[data-act=confirm-dir]').waitFor();
}
