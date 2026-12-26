import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const www = new URL('../../src/BackupMonitor.Api/wwwroot/', import.meta.url);
const origin = 'https://watch.invalid';
export const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const at = s => new Date(Date.UTC(2026, 11, 26, 2, 0, -s)).toISOString();
const rights = ['alerts.read','system.manage','tasks.read','tasks.manage','operations.batch','clients.read'];
export const ep = 'monitored-endpoints', runs = 'execution-runs';

function sample() {
  const clients = ['财务中心','华东仓库','生产一线','采购中心'].map((displayName,i)=>({
    id:id(101+i),displayName,hostname:'HOST-0'+(i+1) }));
  const endpoints = ['财务登录页','库存查询','生产调度','采购审批','合同归档','凭证查询','工单同步','仓库接口'].map((name,i)=>{
    const http = i%3===0, client=clients[i%4];
    return {id:id(i+1),name,clientId:client.id,clientName:client.displayName,enabled:i!==3,probeType:http?'http':'tcp',
      target:http?'https://portal-'+i+'.example.invalid/health':'service-'+i+'.example.invalid',port:http?null:8400+i,
      expectedStatus:http?'200,302':null,expectedContent:http?'登录入口':null,timeoutSeconds:10,intervalSeconds:60,
      failureThreshold:3,slowMilliseconds:i===1?300:null,alertOnFailure:i!==5,consecutiveFailures:i===0?4:0,
      lastStatus:i===0?'down':i===5?null:'up',lastProbedAt:[4,5].includes(i)?null:at(i===2?3600:18),
      lastSuccessAt:i===5?null:at(i===0?500:3800),lastLatencyMs:[10000,0,23,88,53,null,null,18][i],
      lastError:i===0?'连接超时，等待响应超过 10 秒':null};
  });
  const items = ['succeeded','failed','timeout','skipped','running','pending'].map((status,i)=>({
    id:id(200+i),taskId:id(300+i),taskName:['财务账套','库存快照','生产工单','采购附件','凭证归档','仓库台账'][i],
    clientName:clients[i%4].displayName,clientId:clients[i%4].id,sortOrder:i,status,
    commandId:[3,5].includes(i)?null:id(400+i),startedAt:[3,5].includes(i)?null:at(900-i*100),
    finishedAt:i<4?at(810-i*100):null,message:[null,'校验失败 <模拟> '+ '归档文件未完整写入/'.repeat(38),'单项执行超时','任务停用',null,null][i]
  }));
  const history=Array.from({length:23},(_,i)=>{
    const status=['running','partial','pending','cancelled','failed','completed'][i%6];
    const active=['running','pending'].includes(status);
    return {id:id(500+i),name:['夜间联合备份','财务日结','人工立即备份','附件批量上传','生产归档','仓库快照'][i%6]+' · '+(i+1),
      kind:i%6===3?'upload_batch':i%6===2?'manual':'backup_plan',uploadBatchId:i%6===3?id(800+i):null,
      maxConcurrent:2,itemTimeoutMinutes:5,triggerSource:i%6===2?'auto_upload_queued':i%6===3?'manual':'schedule',
      createdAt:at(1000+i*1200),startedAt:status==='pending'?null:at(950+i*1200),finishedAt:active?null:at(100+i*1200),
      totalItems:6,succeededItems:status==='completed'?5:['pending','failed'].includes(status)?0:status==='partial'?3:1,
      failedItems:status==='failed'?5:['partial','running'].includes(status)?2:0,status};
  });
  const queue={activeUploads:2,globalLimit:2,runningItems:1,waitingInRun:1,waitingForUploadSlot:1,
    items:['running','waiting_in_run','waiting_for_slot'].map((wait,i)=>({
      ...items[4+i%2],itemId:i===2?id(206):id(204+i),runId:history[i===2?2:0].id,runName:history[i===2?2:0].name,runMaxConcurrent:2,
      commandType:i===2?'upload_candidate':'precheck_task',wait,runCreatedAt:at(1000),status:i?'pending':'running'}))};
  return {clients,endpoints,history,items,queue,writes:[],queries:[],faults:{}};
}

export async function watch(t, start='endpoints', width=1440, permissions=rights) {
  const browser=await chromium.launch();
  const page=await browser.newPage({viewport:{width,height:width===1440?900:1440},deviceScaleFactor:1,
    timezoneId:'Asia/Shanghai',locale:'zh-CN',reducedMotion:'reduce'});
  const state=sample(),errors=[];
  page.setDefaultTimeout(8000);
  page.on('pageerror', e=>errors.push(e.message));
  t.after(async()=>{await browser.close();assert.deepEqual(errors,[]);});
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin) return route.abort();
    if(!url.pathname.startsWith('/api/')){
      const file=new URL(url.pathname.slice(1)||'index.html',www);
      return file.href.startsWith(www.href)?route.fulfill({path:fileURLToPath(file)}):route.abort();
    }
    const path=url.pathname.split('/').slice(4).join('/'), q=Object.fromEntries(url.searchParams);
    const send=data=>route.fulfill({json:{success:true,data}});
    const fail=status=>route.fulfill({status,json:{success:false,error:{message:'模拟读取失败'}}});
    const paged=list=>send({items:list.slice(((+q.page||1)-1)*q.pageSize,(+q.page||1)*q.pageSize),totalCount:list.length});
    if(path==='me') return req.headers().authorization?send({displayName:'演示值班员',permissions}):fail(401);
    if(path==='refresh') return send({accessToken:'fixture'});
    if(path==='server-identity') return send({version:'1.0'});
    const [resource,key,op]=path.split('/');
    const write=req.method()!=='GET',body=req.postData()?req.postDataJSON():null;
    (write?state.writes:state.queries).push({path,q,body});
    if(state.wait) await state.wait(path,q);
    if(state.faults[path]) return fail(state.faults[path]);
    if(resource==='clients') return paged(state.clients);
    if(resource===ep){
      if(key==='try') return send({success:true,statusCode:200,latencyMs:0,bodyPreview:'<strong>登录入口</strong>'});
      return send(write?body:state.endpoints);
    }
    if(resource===runs){
      if(!key) return paged(state.history.map(x=>({...x,items:[]})));
      if(key==='queue') return send(state.queue);
      const run=state.history.find(x=>x.id===key);
      if(op==='cancel') {run.status='cancelled';run.finishedAt=at(0);}
      return send({...run,items:state.items.map((x,i)=> run.status==='pending'?{...x,status:'pending',commandId:null,startedAt:null,finishedAt:null,message:null}:i<4||run.status==='running'?x:
        {...x,status:run.status==='cancelled'?'cancelled':'succeeded',finishedAt:at(300)})});
    }
    if(resource==='backup-tasks'&&key==='commands'){
      const item=state.items.find(i=>i.commandId===op);
      return send({taskId:item.taskId,commandId:op,commandType:'precheck_task',status:item.status==='failed'?'failed':item.status==='running'?'running':'succeeded',
        resultCode:item.status==='failed'?'FILE_MISSING':null,resultMessage:item.status==='failed'?'缺少凭证文件':null,
        resultPayload:JSON.stringify(item.status==='running'?{progress:{message:'正在重试读取目录'}}:
          {units:['总部','分公司'],candidates:[{businessUnit:'总部',status:'passed',uploadState:'dispatched'},
            {businessUnit:'分公司',status:'required_file_missing'}]})});
    }
    if(resource==='backup-tasks'){
      const tasks=state.items.map(x=>({id:x.taskId,name:x.taskName,clientId:x.clientId,enabled:true}));
      return op?send(null):key?send(tasks.find(x=>x.id===key)):paged(tasks);
    }
    if(resource==='operations'&&key==='upload-batches') return send(state.batch || {id:op,name:'附件批量上传',status:'cancelled',
      totalItems:1,succeededItems:0,failedItems:0,maxConcurrentClients:2,items:[{candidateBackupSetId:id(900),candidateKey:'归档-01',
        clientHostname:'HOST-04',queueStatus:'cancelled',commandStatus:'cancelled',uploadSessionStatus:'cancelled',message:'人工取消'}]});
    return fail(404);
  });
  await page.clock.setFixedTime(new Date(at(0)));
  await page.goto(origin+'/#/'+start);
  await page.locator(start==='runs'?'#vwrap tbody':'#epList tbody').waitFor();
  return {page,state};
}
