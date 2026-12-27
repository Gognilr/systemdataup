import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const www = new URL('../../src/BackupMonitor.Api/wwwroot/', import.meta.url);
const origin = 'https://dispatch.invalid';
export const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const rights = ['system.manage', 'alerts.read', 'clients.manage', 'clients.read'];
const saved = '__UNCHANGED__';
const now = '2026-12-27T02:00:00Z';
const time = minutes => new Date(Date.parse(now)-minutes*60000).toISOString();

function sample() {
  const settings = {
    email:{enabled:true,recipients:['duty@example.invalid'],smtpHost:'mail.example.invalid',smtpPort:587,
      smtpPassword:saved,securityMode:'starttls',filter:{minLevel:'warning',excludedCategories:['cpu']}},
    wecom:{enabled:true,webhookUrl:saved},dingtalk:{enabled:false,webhookUrl:null},
    availableCategories:[{key:'cpu',label:'客户端资源'},{key:'offline',label:'客户端离线'}]
  };
  const deliveries = Array.from({length:21},(_,i)=>{
    const status=['failed','pending','sent','pending','sent','sent'][i%6];
    const channel=['email','wecom','dingtalk'][i%3], count=[3,1,2,0,1,1][i%6];
    return {id:id(100+i),alertId:id(200+i),alertTitle:['财务主库备份失败','仓库节点离线','月末归档超时','销售账套容量告警','上传中断','分店磁盘不足'][i%6]+' · '+(i+1),
      channel,status,recipient:channel==='email'?'duty@example.invalid':'机器人',
      attemptCount:count,lastAttemptAt:count?time(i+1):null,sentAt:status==='sent'?time(i+1):null,
      errorMessage:status==='failed'?'SMTP 550 收件人被拒绝，请核对地址和邮件策略':count&&status==='pending'?'HTTP 429 请求频率超限':null};
  });
  const clients=['财务主库','仓储中心','门店二部','月末归档','研发工作站','物流节点','备用主机','历史节点'].map((displayName,i)=>({
    id:id(i+1),displayName,hostname:'DEMO-0'+(i+1),status:['online','offline','online','online','online','online','disabled','revoked'][i],
    agentVersion:i===0?'2.4.0':'2.3.0',updaterVersion:i===4?null:'2.3.0',
    lastHeartbeatAt:time(i===1?90:2),lastSeenAt:time(i===1?80:1),runtimeState:i===2?'uploading':'idle'
  }));
  const pkg={version:'2.4.0',packageUrl:'https://demo.invalid/downloads/agent.zip',packageSha256:'a'.repeat(64)};
  const rollouts=['running','failed','cancelled','succeeded'].map((status,i)=>{
    const stages=[['succeeded','dispatched','dispatched','waiting'],['succeeded','failed','failed','cancelled'],
      ['dispatched','cancelled'],['succeeded','succeeded']][i];
    const targets=stages.map((stage,j)=>{
      const c=clients[[[0,1,2,3],[0,3,4,5],[1,5],[4,2]][i][j]];
      const sent=!['waiting','cancelled'].includes(stage);
      return {clientId:c.id,hostname:c.hostname,displayName:c.displayName,batchIndex:j===0?0:j===3||i===2?2:1,
        status:stage,versionBefore:'2.3.0',reportedVersion:stage==='succeeded'?(i===3?j?'2.3.0':null:'2.4.0+demo'):stage==='failed'&&j===1?'2.3.0':null,
        dispatchedAt:sent?time(25+i*50):null,commandId:sent?id(500+i*10+j):null,
        errorCode:stage==='failed'?(j===1?'rolled_back':'UPGRADE_TIMEOUT'):null,
        errorMessage:stage==='failed'?(j===1?'安装异常，已切回旧版本':'超时未收到结果'):null};
    });
    const count=s=>stages.filter(x=>s.includes(x)).length;
    return {id:id(20+i),targetVersion:pkg.version,packageUrl:pkg.packageUrl,note:['先行验证','分部升级','暂缓推进','夜间窗口'][i],
      createdAt:time(30+i*50),createdByName:'演示值班员',batchPlan:'1,2,0',currentBatch:i===2?0:1,status,
      totalCount:targets.length,succeededCount:count(['succeeded']),failedCount:count(['failed']),pendingCount:count(['dispatched','waiting']),
      failureReason:i===1?'第 2 批有 2 台未切换到目标版本，后续批次已停止':null,targets};
  });
  return {settings,deliveries,clients,pkg,rollouts,queries:[],writes:[],faults:{},
    thresholds:{clientCpuPercent:85,clientMemoryPercent:90,clientDiskFreePercent:10,renotifyHours:24,recoveryNotify:true},
    digest:{enabled:true,hour:9}};
}

export async function dispatchPage(t, start='notifications/settings', width=1440, permissions=rights) {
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
    (write?state.writes:state.queries).push({path,q,body,method:req.method()});
    if(state.wait) await state.wait(path,q);
    const fault = state.faults[req.method()+' '+path] || state.faults[path];
    if(fault) return fail(fault);
    if(path==='notification-settings'){
      if(write) {
        for(const [channel,field] of [['email','smtpPassword'],['wecom','webhookUrl'],['dingtalk','webhookUrl']])
          state.settings[channel]={...body[channel],[field]:body[channel][field]?saved:null};
      }
      return send(state.settings);
    }
    if(resource==='notification-settings') return send(null);
    if(path==='notification-deliveries') return paged(state.deliveries.filter(r=>
      (!q.channel||r.channel===q.channel)&&(!q.status||r.status===q.status)));
    if(['alert-thresholds','daily-digest'].includes(path)){
      const obj=path==='daily-digest'?state.digest:state.thresholds;
      if(write) Object.assign(obj,body);
      return send(obj);
    }
    if(path==='clients') return paged(state.clients.filter(x=>!q.keyword||x.displayName.includes(q.keyword)));
    if(resource==='clients') return send(state.clients.find(x=>x.id===key));
    if(path==='agent-upgrades/package') return send(state.pkg);
    if(resource==='agent-upgrades'){
      if(key){
        const r=state.rollouts.find(x=>x.id===key);
        if(op==='cancel') {
          r.status='cancelled';
          r.targets.forEach(x=>{if(x.status==='waiting'){x.status='cancelled';r.pendingCount--;}});
        }
        return send(r);
      }
      if(write){
        const first=state.clients.find(x=>x.id===body.clientIds[0]);
        return send({dispatched:1,failed:0,items:[{clientId:first.id,hostname:first.hostname,success:true,commandId:id(77)}]});
      }
      return send(state.rollouts.map(({targets,...row})=>row));
    }
    return fail(404);
  });
  await page.clock.setFixedTime(new Date(now));
  await page.goto(origin+'/#/'+start);
  await page.locator('#view').waitFor();
  return {page,state};
}
