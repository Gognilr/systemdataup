import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const www = new URL('../../src/BackupMonitor.Api/wwwroot/', import.meta.url);
const origin = 'https://storage.invalid';
export const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
export const storage = 'storage-settings', policies = 'retention-policies', gib = 1024 ** 3;
const rights = ['system.manage', 'tasks.read', 'backups.read', 'backups.manage'];
const now = '2026-12-27T02:00:00Z';

function sample() {
  const root = { configuredPath: 'D:\\Repository', effectivePath: 'D:\\Repository', source: 'database',
    exists: true, writable: true, totalBytes: 1000*gib, freeBytes: 27*gib, problem: null };
  const settings = {
    serverHostname: 'DEMO-SRV-01', backupSetsOutsideRoot: 6, activeUploads: 0, inFlightUploads: 0,
    maxConcurrentUploadsTotal: 4, repository: root,
    staging: { ...root, configuredPath: null, source: 'configuration', effectivePath: 'E:\\Staging',
      totalBytes: 500*gib, freeBytes: 345*gib }
  };
  const items = ['财务账套 · 常规','审计周存档','临时归档','合同与采购','门店日结','生产报表','销售数据',
    '每日备份','总部月报','季度结算','仓库备份','历史测试策略'].map((name,i)=>({
    id:id(i+1), name, isDefault:!i, updatedAt:'2026-12-21T12:20:35Z', boundTaskCount:[2,1,0][i] ?? 0,
    keepLastCount:i===1?null:7+i, keepWeeklyCount:i<2?4:null, keepMonthlyCount:i%3===0?12:null,
    keepYearlyCount:i===1?3:null, minimumRetentionDays:i===0?30:0, recycleBinDays:i===1?14:7
  }));
  const tasks = ['财务主库','仓储档案','审计备份','供销清单','合同归档'].map((name,i)=>({
    id:id(50+i), name, retentionPolicyId:[id(1),id(1),id(2),null,null][i],
    clientDisplayName:'演示主机 '+(i+1), enabled:i!==4
  }));
  return { settings, items, tasks, queries:[], writes:[], faults:{},
    capacity:{repositoryBytes:1480*gib,diskFreeBytes:root.freeBytes,diskTotalBytes:root.totalBytes,measuredAt:now},
    groups:[{taskId:id(50),clientId:id(80),totalBytes:42*gib,backupSetCount:3,lockedCount:1}],
    config:{packageCount:1,latestFileName:'demo.bmbp',latestSizeBytes:2*gib,directory:'C:\\Demo\\Config',
      latestExportedAt:'2026-11-16T02:00:00Z',ageDays:41,overdue:true,overdueDays:30},
    reverify:{enabled:true,intervalHours:168,batchSize:1}
  };
}

export async function storagePage(t, start='settings', width=1440, permissions=rights) {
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
    if(path===storage){
      if(write && !state.ignoreSave) {
        for(const [k,prop] of [['repository','repositoryPath'],['staging','stagingPath']]){
          if(state.settings[k].configuredPath!==body[prop]){
            Object.assign(state.settings[k],{configuredPath:body[prop],effectivePath:body[prop]||'E:\\Fallback',
              source:body[prop]?'database':'configuration'});
          }
        }
        if(body.maxConcurrentUploadsTotal!=null) state.settings.maxConcurrentUploadsTotal=body.maxConcurrentUploadsTotal;
      }
      return send(state.settings);
    }
    if(path===storage+'/browse') return send({isDriveList:!q.path,path:q.path||null,
      entries:[{name:'归档',path:'D:\\Repository\\归档'},{name:'长期存放',path:'D:\\Repository\\长期存放'}]});
    if(path==='config-backup/status') return send(state.config);
    if(path==='reverify-settings'){
      if(write) Object.assign(state.reverify,body);
      return send(state.reverify);
    }
    if(path==='reports/task-summary') return send({capacity:state.capacity});
    if(path==='backups/groups' && q.status==='recycle_bin') return paged(state.groups);
    if(resource==='backup-tasks' && op==='precheck') return send(null);
    if(resource==='backup-tasks') return key ? send(state.tasks.find(x=>x.id===key))
      : paged(state.tasks.map(({retentionPolicyId,...row})=>row));
    if(resource===policies){
      const item=state.items.find(x=>x.id===key);
      if(op==='set-default') state.items.forEach(x=>{x.isDefault=x===item});
      else if(req.method()==='DELETE') state.items=state.items.filter(x=>x!==item);
      else if(write && item) Object.assign(item,body);
      else if(write) state.items.push({...body,id:id(99),boundTaskCount:0,isDefault:false,updatedAt:now});
      return send(key?item:write?state.items.at(-1):state.items);
    }
    return fail(404);
  });
  await page.clock.setFixedTime(new Date(now));
  await page.goto(origin+'/#/'+start);
  await page.locator(start==='settings'?'#st_save, #storageBody .empty, #storageBody .duty-empty':'#vwrap tbody, #vwrap [role=alert]').first().waitFor();
  return {page,state};
}
