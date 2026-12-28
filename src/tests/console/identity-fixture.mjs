import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const www = new URL('../../src/BackupMonitor.Api/wwwroot/', import.meta.url);
const origin = 'https://identity.invalid';
const now = '2026-12-28T02:00:00Z';
const time = minutes => new Date(Date.parse(now) - minutes * 60000).toISOString();
export const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const rights = ['audit.read', 'clients.read', 'clients.manage'];
const tokenPath = 'registration-tokens';
const sample = () => {
  const audits = Array.from({ length: 26 }, (_, i) => ({
    id: id(i+1), occurredAt: time(3 + i*90), userId: id(40+i%3),
    usernameSnapshot: ['演示值班员','分部管理员','演示管理员'][i%3],
    clientIp: '192.0.2.'+(i+1), action: ['client.update','restore.create','auth.login','task.update'][i%4],
    resourceType: ['client','restore','user','task'][i%4], resourceId: id(100+i),
    requestId: 'DEMO-REQUEST-'+(i+1), result: i%4===1?'failure':'success',
    errorCode: i%4===1?'CLIENT_OFFLINE':null, errorMessage: i%4===1?'目标客户端离线，申请未受理':null,
    beforeData: i%2===0?JSON.stringify({displayName:'一部',enabled:false}):null,
    afterData: i%2===0?JSON.stringify({displayName:'总部',enabled:true,activeUploads:0}):null
  }));
  Object.assign(audits[3],{result:null,userId:null,usernameSnapshot:null,resourceId:null,requestId:null});
  Object.assign(audits[4],{action:'client.'+'update_branch_'.repeat(9),requestId:'demo-'.repeat(24)});
  const tokens = ['总部新增设备','分部安装','临时登记','旧批次','历史登记','已停用','缺少记录','存量分组'].map((name,i)=>({
    id:id(60+i),name,clientGroupId:i===1||i===7?id(55):null,clientGroupName:i===1?'华东分部':null,
    usedCount:[0,2,0,2,0,1,null,0][i], maxUses:[1,5,3,2,3,3,2,1][i],
    createdAt:time(3000+i*120), expiresAt:[time(-120),null,time(60),null,time(500),null,null,null][i],
    status:['active','active','active','expired','expired','revoked','active','expired'][i]
  }));
  return { audits,tokens,requests:[],faults:{},copyCount:0,logins:0,changes:0,expired:false };
};

export async function identityPage(t, start='audit', width=1440, permissions=rights) {
  const browser=await chromium.launch();
  const page=await browser.newPage({viewport:{width,height:width===1440?900:1440},deviceScaleFactor:1,
    timezoneId:'Asia/Shanghai',locale:'zh-CN',reducedMotion:'reduce'});
  const state=sample();
  let errors=0;
  page.setDefaultTimeout(8000);
  page.on('pageerror',()=>errors++);
  t.after(async()=>{await browser.close();assert.equal(errors,0,'unexpected browser error');});
  await page.exposeFunction('mockCopy',async value=>{
    if (value !== '仅供模拟 · 不具备登记能力') throw Error('unexpected copy');
    state.copyCount++;
    if (state.denyCopy) throw Error('unavailable');
  });
  await page.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:window.mockCopy}}));
  const user={id:id(40),username:'demo',displayName:'演示管理员',permissions};
  state.authenticated=start!=='login';
  await page.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin) return route.abort();
    if(!url.pathname.startsWith('/api/')){
      const file=new URL(url.pathname.slice(1)||'index.html',www);
      return file.href.startsWith(www.href)?route.fulfill({path:fileURLToPath(file)}):route.abort();
    }
    const path=url.pathname.split('/').slice(4).join('/'), q=Object.fromEntries(url.searchParams);
    const send=data=>route.fulfill({json:{success:true,data}});
    const fail=(status,code='DEMO')=>route.fulfill({status,json:{success:false,error:{code,message:status===401?'用户名或密码错误':'模拟请求未完成'}}});
    const method=req.method();
    state.requests.push({path,q,method});
    if(path==='login') state.logins++;
    if(path==='change-password') state.changes++;
    if(state.wait) await state.wait(path,q);
    if(state.faults[path]) return fail(state.faults[path]);
    if(path==='server-identity') return send({version:'2.4.0',fingerprint:'0123456789ABCDEF'.repeat(4)});
    if(path==='refresh') return state.authenticated&&!state.expired?send({accessToken:'mock'}):fail(401);
    if(path==='me') return req.headers().authorization?send({...user,mustChangePassword:!!state.force}):fail(401);
    if(path==='login'){
      if(!state.allowLogin) return fail(401);
      state.authenticated=true;
      return send({accessToken:'mock',user:{...user,mustChangePassword:!!state.force},mustChangePassword:!!state.force});
    }
    if(state.expired) return fail(401);
    if(path==='change-password'){ state.authenticated=false;return send(null); }
    if(path==='audit-logs'){
      const rows=state.audits.filter(x=>(!q.action||x.action===q.action||x.action.startsWith(q.action+'.'))
        &&(!q.result||q.result===x.result)&&(!q.resourceId||q.resourceId===x.resourceId)
        &&(!q.from||Date.parse(x.occurredAt)>=Date.parse(q.from))&&(!q.to||Date.parse(x.occurredAt)<=Date.parse(q.to)));
      const offset=(+q.page-1)*q.pageSize;
      return send({items:rows.slice(offset,offset+Number(q.pageSize)),totalCount:rows.length});
    }
    if(path===tokenPath&&method==='GET') return send(state.tokens.filter(x=>q.includeInactive==='true'||x.status==='active'));
    if(path===tokenPath&&method==='POST'){
      const body=req.postDataJSON();
      const row={...body,id:id(88),createdAt:now,status:'active',clientGroupId:body.clientGroupId||null,
        clientGroupName:body.clientGroupId?'华东分部':null,usedCount:0};
      state.tokens.unshift(row);
      return send({registrationToken:row,token:'仅供模拟 · 不具备登记能力'});
    }
    if(path.endsWith('/revoke')){
      state.tokens.find(x=>x.id===path.split('/')[1]).status='revoked';
      return send(null);
    }
    if(path==='clients/groups')return send([{id:id(55),name:'华东分部'}]);
    return fail(404);
  });
  await page.clock.setFixedTime(new Date(now));
  await page.goto(origin+'/#/'+start);
  await page.waitForSelector('#view,#lg_user,#cp_old');
  return {page,state};
}
