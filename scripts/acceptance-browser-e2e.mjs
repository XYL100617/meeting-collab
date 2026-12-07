import assert from 'node:assert/strict';
import {cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {spawn, spawnSync} from 'node:child_process';
import {createServer} from 'node:net';
import {scryptSync} from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const temp=await mkdtemp(path.join(os.tmpdir(),'meeting-acceptance-browser-'));
const stage=path.join(temp,'app'),downloads=path.join(temp,'downloads'),profile=path.join(temp,'chrome-profile');
let server,chrome,cdp,seq=0,appUrl='';
const pending=new Map();
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const freePort=()=>new Promise((resolve,reject)=>{const s=createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p))})});
async function waitFor(fn,label,timeout=12000){const end=Date.now()+timeout;while(Date.now()<end){const value=await fn();if(value)return value;await sleep(100)}throw Error(`等待超时：${label}`)}
async function cdpSend(method,params={}){const id=++seq;return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{pending.delete(id);reject(Error(`CDP 超时：${method}`))},15000);pending.set(id,{resolve:value=>{clearTimeout(timer);resolve(value)},reject});cdp.send(JSON.stringify({id,method,params}))})}
async function reloadPage(){await cdpSend('Page.navigate',{url:appUrl});await waitFor(async()=>{try{return await evaluate('document.readyState==="complete"&&!!document.querySelector("#page-content")')}catch{return false}},'浏览器页面刷新完成');}
async function evaluate(expression){const result=await cdpSend('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(result.exceptionDetails)throw Error(result.exceptionDetails.exception?.description||result.exceptionDetails.text);return result.result?.value}
async function click(selector){let lookup=selector;const isHiddenTask=await evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});return !!e?.closest('#task-history-content')})()`);if(isHiddenTask){await click('[data-action="show-task-history"]');lookup=`#modal-layer ${selector}`}const point=await evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(lookup)});if(!e)return null;let ancestor=e.matches('summary')?e.parentElement?.parentElement?.closest('details'):e.parentElement?.closest('details');while(ancestor){ancestor.open=true;ancestor=ancestor.parentElement?.closest('details')}e.scrollIntoView({block:'center',inline:'center'});const r=e.getBoundingClientRect();return r.width&&r.height?{x:r.x+r.width/2,y:r.y+r.height/2}:null})()`);if(!point)throw Error(`不可点击或不存在：${selector}`);await cdpSend('Input.dispatchMouseEvent',{type:'mouseMoved',...point});await cdpSend('Input.dispatchMouseEvent',{type:'mousePressed',...point,button:'left',clickCount:1});await cdpSend('Input.dispatchMouseEvent',{type:'mouseReleased',...point,button:'left',clickCount:1})}
async function setValue(selector,value){const ok=await evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)return false;e.value=${JSON.stringify(value)};e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));return true})()`);if(!ok)throw Error(`输入框不存在：${selector}`)}
async function setHtml(selector,html){const ok=await evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)return false;e.innerHTML=${JSON.stringify(html)};e.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText'}));return true})()`);if(!ok)throw Error(`富文本编辑器不存在：${selector}`)}
async function chooseFile(selector,filePath){await cdpSend('DOM.enable');const document=await cdpSend('DOM.getDocument',{depth:-1});const {nodeId}=await cdpSend('DOM.querySelector',{nodeId:document.root.nodeId,selector});if(!nodeId)throw Error(`文件输入框不存在：${selector}`);await cdpSend('DOM.setFileInputFiles',{nodeId,files:[filePath]})}
async function text(){return evaluate('document.body.innerText')}
async function expectVisible(selector,label=selector){await waitFor(()=>evaluate(`!!document.querySelector(${JSON.stringify(selector)})`),label)}
async function login(account){await expectVisible('#auth-form','登录表单');await setValue('#auth-form [name=account]',account);await setValue('#auth-form [name=password]','test1234');await click('#auth-form [type=submit]');await waitFor(()=>evaluate('!document.querySelector("#auth-form")&&document.querySelector("#connection-status")?.dataset.status==="saved"&&!!document.querySelector("#page-content h1")'),'登录并加载项目完成')}
async function navigate(view){await evaluate(`(()=>{let el=document.querySelector('[data-view="${view}"]'),panel=el?.closest('[data-nav-panel]');while(panel){const key=panel.dataset.navPanel,toggle=document.querySelector('.nav-caret-button[data-nav-toggle="'+key+'"]');if(toggle&&toggle.getAttribute('aria-expanded')!=='true')toggle.click();panel=panel.parentElement?panel.parentElement.closest('[data-nav-panel]'):null}return true})()`);await click(`[data-view="${view}"]`);const selector=`.nav-item[data-view="${view}"]`;await waitFor(()=>evaluate(`document.querySelector(${JSON.stringify(selector)})?.classList.contains("active")`),`导航到 ${view}`).catch(async error=>{throw Error(`${error.message}; 页面状态=${await evaluate(`JSON.stringify({url:location.href,nav:document.querySelector(${JSON.stringify(selector)})?.className,heading:document.querySelector("#page-content h1")?.textContent,errors:[...document.querySelectorAll(".toast,.auth-error")].map(x=>x.textContent)})`)}`)})}
async function assertNoHorizontalOverflow(view,width){await cdpSend('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:false});await evaluate(`currentView=${JSON.stringify(view)};${view==='personal'?'currentPerson=currentUser.id;':''}render()`);const layout=await evaluate(`({width:innerWidth,document:document.documentElement.scrollWidth,body:document.body.scrollWidth,content:document.querySelector('#page-content')?.scrollWidth,heading:document.querySelector('#page-content h1')?.textContent})`);assert.ok(layout.document<=width+1&&layout.body<=width+1,`${view} 页面在 ${width}px 视口横向溢出：${JSON.stringify(layout)}`)}
async function createTask(title,ownerId='u2',projectId='p1',files=[]){
  await click('[data-action="new-task"]');await expectVisible('#task-create-form');
  await setValue('#task-create-form [name=title]',title);await setHtml('#task-create-form [data-rich-editor="task"]','<p>交付可检查成果：'+title+'</p>');
  await setValue('#task-create-form [name=ownerId]',ownerId);await setValue('#task-create-form [name=dueAt]',new Date(Date.now()+3*86400000).toISOString().slice(0,16));
  await setValue('#task-create-form [name=acceptance]','页面、接口与记录均可核对');for(const file of files)await chooseFile('#task-create-form [name=taskAttachments]',file);await click('[data-action="submit-modal"]');
  await waitFor(()=>evaluate('!document.querySelector("#task-create-form")||!!document.querySelector(".toast.error")'),'任务保存');if(await evaluate('!!document.querySelector("#task-create-form")'))throw Error(`创建任务失败：${await evaluate('[...document.querySelectorAll(".toast.error")].map(x=>x.textContent).join("；")')}`);
  const state=await pageApi('/api/state','GET',null,projectId);const task=state.tasks.find(x=>x.title===title);assert.ok(task,`负责人项目数据中应有任务 ${title}`);return task;
}
async function pageApi(route,method='GET',body=null,projectId='p1'){
  const result=await evaluate(`fetch(${JSON.stringify(route)},{method:${JSON.stringify(method)},headers:{'content-type':'application/json','X-Project-Id':${JSON.stringify(projectId)}},credentials:'same-origin',...((${body===null})?{}:{body:JSON.stringify(${JSON.stringify(body)} )})}).then(async r=>({status:r.status,data:await r.json()}))`);
  assert.ok(result,`API 未返回：${route}`);return result.data;
}
async function loginAs(account){if(await evaluate('!!document.querySelector("#auth-form")'))return login(account);await click('#top-avatar');await waitFor(()=>evaluate('!document.querySelector("#user-menu").hidden'),'账户菜单');await click('#user-menu [data-action="logout"]');await expectVisible('#auth-form','退出后登录表单');await login(account)}
async function selectProject(id){await click('#workspace-toggle');await waitFor(()=>evaluate('!document.querySelector("#project-menu").hidden'),'项目菜单');await click(`#project-menu [data-project="${id}"]`);await waitFor(()=>evaluate(`document.querySelector("#active-project-name")?.textContent==${JSON.stringify(id)}`),`打开项目 ${id}`)}
async function submitTask(task){await waitFor(()=>evaluate(`!!document.querySelector('[data-task="${task.id}"] [data-task-action="start"]')`),'负责人开始入口');await click(`[data-task="${task.id}"] [data-task-action="start"]`);await waitFor(()=>evaluate(`document.querySelector('[data-task="${task.id}"] .work-meta b')?.textContent==="进行中"`),'任务开始');}
async function createLog(title,taskIds,html='<p>完成阶段工作，保留验收证据。</p>'){
  await click(`[data-task-write-log="${taskIds[0]}"]`);await expectVisible('#log-form');
  await setValue('#log-form [name=title]',title);await setValue('#log-form [name=date]',new Date().toISOString().slice(0,10));
  await setValue('#log-form [name=logType]','任务日志');
  await evaluate(`(()=>{const s=document.querySelectorAll('#log-form input[name=taskIds]');for(const o of s)o.checked=${JSON.stringify(taskIds)}.includes(o.value);s.forEach(o=>o.dispatchEvent(new Event('change',{bubbles:true})))})()`);
  await setHtml('#log-form [data-rich-editor="log"]',html);await click('[data-action="submit-modal"]');
  await waitFor(()=>evaluate('!document.querySelector("#log-form")'),'日志发布');
  const state=await pageApi('/api/state','GET',null,'p1');return state.logs.find(x=>x.title===title);
}
async function submitForAcceptance(task,artifactFile=null){
  await loginAs('worker2');for(const view of ['work','journal','personal'])for(const width of [390,768])await assertNoHorizontalOverflow(view,width);await cdpSend('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});await navigate('work');
  await waitFor(()=>evaluate(`!!document.querySelector('[data-task="${task.id}"] [data-task-action="submit"]')`),'提交入口').catch(async error=>{throw Error(`${error.message}; 任务卡=${await evaluate(`document.querySelector('[data-task="${task.id}"]')?.innerText`)}; 按钮=${await evaluate(`JSON.stringify([...document.querySelectorAll('[data-task="${task.id}"] button')].map(x=>x.outerHTML))`)}`)});await click(`[data-task="${task.id}"] [data-task-action="submit"]`);await expectVisible('#task-action-form');
  assert.equal(await evaluate('!!document.querySelector("#task-action-form [name=logIds]")'),false,'关联工作日志栏已移除');
  assert.equal(await evaluate('document.querySelector("#task-action-form").innerText.includes("关联工作日志")'),false,'关联工作日志标签和提示均已移除');
  assert.equal(await evaluate('!!document.querySelector("#task-action-form [name=artifacts]")'),false,'成果链接输入栏已移除');
  if(artifactFile)await chooseFile('#task-action-form [name=artifactFiles]',artifactFile);await setValue('#task-action-form [name=note]','本次交付说明完整');await click('[data-action="submit-modal"]');
  await waitFor(()=>evaluate('!document.querySelector("#task-action-form")'),'提交验收');
}
async function acceptTask(task){await loginAs('leader1');await navigate('work');assert.ok(!(await text()).includes('乙的私有未完成步骤'),'组长界面不得出现私有子任务');assert.equal(await evaluate(`!!document.querySelector('[data-task="${task.id}"] [data-task-action="accept"]')`),false,'全部任务中移除验收通过按钮');const latest=(await pageApi('/api/state')).tasks.find(item=>item.id===task.id);const accepted=await pageApi('/api/tasks/action','POST',{id:task.id,version:latest.version,action:'accept',reason:'交付符合验收标准'});assert.equal(accepted.status,'已完成','后台验收功能保留');await evaluate("load()")}

try{
  await mkdir(downloads,{recursive:true});await mkdir(path.join(stage,'data'),{recursive:true});
  await cp(path.join(root,'server.mjs'),path.join(stage,'server.mjs'));await cp(path.join(root,'public'),path.join(stage,'public'),{recursive:true});await cp(path.join(root,'scripts'),path.join(stage,'scripts'),{recursive:true});await mkdir(path.join(stage,'data','uploads'),{recursive:true});
  const people=[{id:'u1',name:'组长甲',role:'组长'},{id:'u2',name:'组员乙',role:'组员'},{id:'u3',name:'组员丙',role:'组员'}];
  const accounts=people.map((p,i)=>({id:p.id,name:p.name,account:['leader1','worker2','peer3'][i],salt:`acceptance-${i}`,password:scryptSync('test1234',`acceptance-${i}`,64).toString('hex')}));
  const workspace=(id,leader)=>({project:{id,name:id,topic:'浏览器验收隔离项目',status:'进行中',startDate:'2026-01-01',endDate:'2027-12-31',createdAt:id==='p1'?'2026-01-01T00:00:00.000Z':'2026-01-02T00:00:00.000Z'},people:people.map(p=>({...p,role:p.id===leader?'组长':'组员'})),meetings:[],assignments:[],tasks:[],taskSequences:{},personalSubtasks:[],personalSubtaskHistory:[],logs:[],events:[],files:[],invites:[],focusMarks:[]});
  const overdue={id:'seed-overdue',number:'20250101-001',projectId:'p1',title:'验收逾期筛选样本',description:'历史样本',descriptionHtml:'<p>历史样本</p>',acceptance:'样本标准',ownerId:'u2',owner:'组员乙',priority:'P0',due:'2025-01-01',dueAt:'2025-01-01T12:00:00.000Z',status:'待处理',createdById:'u1',createdBy:'组长甲',createdAt:'2025-01-01T00:00:00.000Z',version:1,submissions:[],history:[]};
  const p1=workspace('p1','u1'),p2=workspace('p2','u3');p1.tasks.push(overdue);
  if(process.argv.includes('--work-layout-only')){
    for(const [index,status] of ['待处理','进行中','待验收','已完成','已取消'].entries())p1.tasks.push({...overdue,id:`layout-${index}`,legacyAssignmentId:`legacy-${index}`,number:`历史-${index}`,title:`布局验收${status}`,status});
    p1.tasks.push({...overdue,id:'layout-mine',legacyAssignmentId:'legacy-mine',number:'历史-本人',title:'本人负责的历史任务',ownerId:'u1',owner:'组长甲',status:'已取消'});
  }
  await writeFile(path.join(stage,'data','store.json'),JSON.stringify({accounts,workspaces:[p1,p2],todos:[],notifications:[],sessions:[]}));
  const port=await freePort();server=spawn(process.execPath,['server.mjs'],{cwd:stage,env:{PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,TEMP:temp,TMP:temp,HOST:'127.0.0.1',PORT:String(port)},stdio:['ignore','pipe','pipe']});
  let serverOutput='';server.stdout.on('data',chunk=>serverOutput+=chunk);server.stderr.on('data',chunk=>serverOutput+=chunk);
  const base=`http://127.0.0.1:${port}`;appUrl=base;await waitFor(async()=>{try{return (await fetch(base+'/')).ok}catch{return false}},'隔离应用启动');
  const chromePath=process.env.CHROME_BIN||'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  chrome=spawn(chromePath,['--headless=new','--no-first-run','--no-default-browser-check','--disable-gpu','--no-sandbox','--remote-allow-origins=*',`--user-data-dir=${profile}`,'--remote-debugging-port=0','about:blank'],{stdio:'ignore'});
  const activeFile=path.join(profile,'DevToolsActivePort');await waitFor(async()=>{try{return await readFile(activeFile,'utf8')}catch{return false}},'Chrome DevTools 端口');
  const [debugPort]= (await readFile(activeFile,'utf8')).trim().split(/\r?\n/);const debugBase=`http://127.0.0.1:${debugPort}`;
  const targets=await waitFor(async()=>{try{return await (await fetch(debugBase+'/json/list')).json()}catch{return false}},'Chrome 页面目标');
  const target=targets.find(x=>x.type==='page');assert.ok(target,'Chrome 没有页面目标');
  cdp=new WebSocket(target.webSocketDebuggerUrl);await new Promise((resolve,reject)=>{cdp.onopen=resolve;cdp.onerror=reject;cdp.onmessage=event=>{const m=JSON.parse(event.data);if(m.id&&pending.has(m.id)){const p=pending.get(m.id);pending.delete(m.id);m.error?p.reject(Error(m.error.message)):p.resolve(m.result)}else if(m.method==='Page.javascriptDialogOpening')void cdpSend('Page.handleJavaScriptDialog',{accept:true});else if(m.method==='Runtime.exceptionThrown')process.stderr.write(`浏览器异常：${m.params.exceptionDetails.text}\n`)}});
  await cdpSend('Page.enable');await cdpSend('Runtime.enable');await cdpSend('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});await cdpSend('Page.setDownloadBehavior',{behavior:'allow',downloadPath:downloads});await cdpSend('Page.navigate',{url:base});
  await waitFor(()=>evaluate('!!document.querySelector("#auth-layer")'),'登录布局');for(const width of [720,701]){await cdpSend('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:false});assert.ok(await evaluate('document.querySelector("#auth-layer").scrollWidth<=document.querySelector("#auth-layer").clientWidth+1'),`登录页在${width}px视口不得横向溢出`)}await cdpSend('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});

  await login('leader1');
  if(process.argv.includes('--journal-access-only')){
    await navigate('work');const task=await createTask('日志归类关联任务','u2');
    const leaderLog=await pageApi('/api/logs','POST',{title:'组长日常日志',text:'组长工作记录',logType:'项目日常日志',date:new Date().toISOString().slice(0,10)});
    await loginAs('worker2');const taskLog=await pageApi('/api/logs','POST',{title:'组员任务日志',text:'任务关联的工作记录',logType:'任务日志',taskIds:[task.id],date:new Date().toISOString().slice(0,10)});const dailyLog=await pageApi('/api/logs','POST',{title:'组员日常日志',text:'普通工作记录',logType:'项目日常日志',date:new Date().toISOString().slice(0,10)});
    await loginAs('peer3');const peerLog=await pageApi('/api/logs','POST',{title:'其他成员日志',text:'其他成员工作记录',logType:'项目日常日志',date:new Date().toISOString().slice(0,10)});
    await loginAs('leader1');await navigate('journal');
    assert.equal(await evaluate('document.querySelectorAll(".journal-list > details").length'),1,'所有日志放进一个项目日常日志框');assert.equal(await evaluate('document.querySelectorAll(".journal-unlinked .log-card").length'),4,'组长看到任务日志和日常日志');assert.equal(await evaluate('!!document.querySelector(".journal-task-group,.journal-ended-group")'),false,'不再把日志放在框外按任务分组');
    await loginAs('worker2');await navigate('journal');
    assert.equal(await evaluate('document.querySelector("#log-author-filter").disabled'),true,'组员不能切换其他日志作者');assert.equal(await evaluate('document.querySelector("#log-author-filter").value'),'u2');
    assert.deepEqual((await evaluate('Array.from(document.querySelectorAll(".journal-list .log-card"),card=>card.dataset.log)')).sort(),[taskLog.id,dailyLog.id].sort());
    await evaluate("logAuthorFilter='u3';render()");assert.equal(await evaluate('document.querySelectorAll(".journal-list .log-card").length'),2,'组员筛选无法扩大日志范围');
    await click('[data-action=new-log]');await expectVisible('#log-form');await setValue('#log-form [name=title]','新添加工作日志');await setHtml('#log-form [data-rich-editor=log]','<p>新日志自动归入项目日常日志</p>');await click('[data-action=submit-modal]');await waitFor(()=>evaluate('!document.querySelector("#log-form")'),'新增日志保存');
    assert.equal(await evaluate('document.querySelectorAll(".journal-list > details").length'),1);assert.equal(await evaluate('document.querySelectorAll(".journal-unlinked .log-card").length'),3,'新增工作日志进入同一框');
    await click('.journal-unlinked > summary');assert.equal(await evaluate('document.querySelector(".journal-unlinked").open'),true,'项目日常日志框可以展开');
    await loginAs('leader1');await navigate('journal');assert.equal(await evaluate('document.querySelectorAll(".journal-unlinked .log-card").length'),5);assert.equal(await evaluate('document.querySelector("#log-author-filter").disabled'),false);
    await setValue('#log-author-filter','u2');assert.equal(await evaluate('document.querySelectorAll(".journal-unlinked .log-card").length'),3,'组长保留按作者筛选功能');
    const allLogs=await pageApi('/api/state');assert.ok(allLogs.logs.some(log=>log.id===leaderLog.id));assert.ok(allLogs.logs.some(log=>log.id===peerLog.id));assert.deepEqual(allLogs.logs.find(log=>log.id===taskLog.id).taskIds,[task.id],'既有任务关联仍保留');
    console.log('PASS: all existing/new task and daily logs in one project daily group, leader-wide logs and member-only own logs');
  }else if(process.argv.includes('--task-card-actions-only')){
    const cards=[];
    for(const ownerId of ['u1','u2'])for(const status of ['待处理','进行中','待验收','已完成','已取消'])for(const expired of [false,true])cards.push({...overdue,id:`card-${cards.length}`,number:`卡片-${cards.length}`,title:`${ownerId}-${status}-${expired}`,ownerId,owner:ownerId==='u1'?'组长甲':'组员乙',status,due:expired?'2025-01-01':'2099-01-01',dueAt:expired?'2025-01-01T12:00:00.000Z':'2099-01-01T12:00:00.000Z'});
    await navigate('work');await evaluate(`state.tasks=${JSON.stringify(cards)};render()`);await click('[data-action=show-task-history]');
    const rows=await evaluate(`Array.from(document.querySelectorAll('#modal-layer [data-task]'),card=>({id:card.dataset.task,background:getComputedStyle(card).backgroundColor,border:getComputedStyle(card).borderColor,createdColor:getComputedStyle(card.querySelector('.work-meta span:nth-child(2)')).color,buttons:Array.from(card.querySelectorAll('.work-card-actions button'),button=>button.textContent.trim())}))`);
    assert.equal(rows.length,cards.length);assert.equal(new Set(rows.map(row=>row.background)).size,1,'所有任务卡片背景统一');assert.equal(new Set(rows.map(row=>row.border)).size,1,'所有任务卡片边框统一');assert.equal(new Set(rows.map(row=>row.createdColor)).size,1,'创建时间文字颜色统一');
    for(const row of rows){const task=cards.find(item=>item.id===row.id);if(task.status==='待验收')assert.deepEqual(row.buttons,['撤回提交','退回任务','取消任务']);else if(['待处理','进行中'].includes(task.status)&&task.due==='2025-01-01')assert.deepEqual(row.buttons,['改派','修改要求','取消任务']);else if(task.status==='已完成')assert.deepEqual(row.buttons,task.ownerId==='u1'?['写任务日志','重新打开任务']:['重新打开任务']);else if(task.status==='已取消')assert.deepEqual(row.buttons,['恢复任务']);}
    await click('.modal-close');
    {
      const pendingTask=await createTask('组长处理组员待验收任务','u2');await loginAs('worker2');
      await pageApi('/api/tasks/action','POST',{id:pendingTask.id,version:1,action:'start'});await pageApi('/api/tasks/action','POST',{id:pendingTask.id,version:2,action:'submit',note:'成员提交成果'});
      await loginAs('leader1');await navigate('work');
      await click(`[data-task="${pendingTask.id}"] [data-task-action=withdraw]`);await expectVisible('#task-action-form');await setValue('#task-action-form [name=reason]','组长要求补充成果');await click('[data-action=submit-modal]');await waitFor(()=>evaluate('!document.querySelector("#task-action-form")'),'组长撤回成员提交');
      const latest=(await pageApi('/api/state')).tasks.find(task=>task.id===pendingTask.id);assert.equal(latest.status,'进行中');assert.equal(latest.submissions[0].withdrawnById,'u1');assert.equal(latest.submissions[0].byId,'u2');
      await loginAs('worker2');await pageApi('/api/tasks/action','POST',{id:latest.id,version:latest.version,action:'submit',note:'再次提交'});await loginAs('leader1');await navigate('work');
      await click(`[data-task="${pendingTask.id}"] [data-task-action=return]`);await expectVisible('#task-action-form');await setValue('#task-action-form [name=reason]','验收未通过');assert.equal(await evaluate('document.querySelector("#task-action-form").checkValidity()'),false,'退回必须填写修改要求');await setValue('#task-action-form [name=revisionRequest]','补充缺失的成果和验证记录');await click('[data-action=submit-modal]');await waitFor(()=>evaluate('!document.querySelector("#task-action-form")'),'组长退回组员任务');
      const returned=(await pageApi('/api/state')).tasks.find(task=>task.id===pendingTask.id);assert.equal(returned.status,'进行中');assert.equal(returned.acceptanceHistory[0].result,'退回');assert.equal(returned.acceptanceHistory[0].byId,'u1');assert.equal(returned.acceptanceHistory[0].revisionRequest,'补充缺失的成果和验证记录');
      await loginAs('worker2');await pageApi('/api/tasks/action','POST',{id:returned.id,version:returned.version,action:'submit',note:'补充后提交'});await loginAs('leader1');await navigate('work');await click(`[data-task="${pendingTask.id}"] [data-task-action=cancel]`);await expectVisible('#task-action-form');await setValue('#task-action-form [name=reason]','组长取消任务');await click('[data-action=submit-modal]');await waitFor(()=>evaluate('!document.querySelector("#task-action-form")'),'组长取消待验收任务');assert.equal((await pageApi('/api/state')).tasks.find(task=>task.id===pendingTask.id).status,'已取消');
    }
    await loginAs('worker2');await navigate('work');await evaluate(`state.tasks=${JSON.stringify(cards)};render()`);await click('[data-action=show-task-history]');
    const memberRows=await evaluate(`Array.from(document.querySelectorAll('#modal-layer [data-task]'),card=>({id:card.dataset.task,buttons:Array.from(card.querySelectorAll('.work-card-actions button'),button=>button.textContent.trim())}))`);
    assert.ok(memberRows.every(row=>cards.find(task=>task.id===row.id).ownerId==='u2'));const memberOverdue=memberRows.find(row=>cards.find(task=>task.id===row.id).status==='待处理'&&cards.find(task=>task.id===row.id).due==='2025-01-01');assert.ok(memberOverdue.buttons.includes('开始'));assert.ok(!memberOverdue.buttons.includes('取消任务'));for(const row of memberRows.filter(row=>cards.find(task=>task.id===row.id).status==='待验收'))assert.deepEqual(row.buttons,['撤回提交']);
    console.log('PASS: uniform task colors, three overdue/pending actions, leader withdraw/return/cancel on member tasks and preserved member permissions');
  }else if(process.argv.includes('--task-access-only')){
    await navigate('work');
    assert.equal(await evaluate('document.querySelector("[data-task-scope=all]").disabled'),false,'组长可查看全部成员任务');
    assert.equal(await evaluate('!!document.querySelector("[data-action=new-task]")'),true,'组长显示新建任务入口');
    const workerTask=await createTask('权限验收-乙负责','u2');const peerTask=await createTask('权限验收-丙负责','u3');
    await loginAs('worker2');await navigate('work');
    assert.equal(await evaluate('document.querySelector("[data-task-scope=all]").disabled'),true,'组员无法点击全部成员任务');
    assert.equal(await evaluate('document.querySelector("[data-task-scope=mine]").getAttribute("aria-pressed")'),'true','组员默认查看本人任务');
    assert.equal(await evaluate('!!document.querySelector("[data-action=new-task]")'),false,'组员不能新建任务');
    assert.equal(await evaluate('document.querySelector("#task-owner-filter").disabled'),true,'组员不能切换其他负责人');
    await evaluate('showMine=false;render()');
    assert.equal(await evaluate('document.querySelector("[data-task-scope=mine]").getAttribute("aria-pressed")'),'true','重绘仍强制本人任务范围');
    await click('[data-action="show-task-history"]');await expectVisible('#modal-layer .work-card');
    const visibleTasks=await evaluate('[...document.querySelectorAll("#modal-layer [data-task]")].map(item=>item.dataset.task)');
    assert.ok(visibleTasks.includes(workerTask.id));assert.ok(!visibleTasks.includes(peerTask.id));
    await click('.modal-close');await waitFor(()=>evaluate('!document.querySelector("#modal-layer .modal")'),'关闭本人任务列表');
    assert.equal(await evaluate('document.querySelector("#side-people").hidden'),true,'项目成员默认下拉收起');
    assert.equal(await evaluate('getComputedStyle(document.querySelector("#side-people")).display'),'none','收起后成员列表不占空间');
    assert.equal(await evaluate('document.querySelector("#side-members-toggle").getAttribute("aria-expanded")'),'false');
    await click('#side-members-toggle');
    assert.equal(await evaluate('document.querySelector("#side-people").hidden'),false,'点击展开项目成员');
    assert.equal(await evaluate('document.querySelector("#side-members-toggle").getAttribute("aria-expanded")'),'true');
    assert.equal(await evaluate('document.querySelectorAll("#side-people [data-action=member-timeline]").length'),3,'保留成员点击入口');
    assert.equal(await evaluate('document.querySelector("#invite-mini").hidden'),true,'组员的邀请权限保持不变');
    await click('#side-members-toggle');
    assert.equal(await evaluate('document.querySelector("#side-people").hidden'),true,'再次点击收起项目成员');
    await loginAs('leader1');await navigate('work');
    assert.equal(await evaluate('!!document.querySelector("[data-action=new-task]")'),true,'切回组长后恢复新建任务入口');
    assert.equal(await evaluate('document.querySelector("[data-task-scope=all]").disabled'),false);
    assert.equal(await evaluate('document.querySelector("#invite-mini").hidden'),false,'组长的邀请入口保持不变');
    await click('#invite-mini');await expectVisible('#invite-code','组长仍可添加成员');
    assert.ok(await evaluate('document.querySelector("#invite-code").value'));
    await click('.modal-close');await waitFor(()=>evaluate('!document.querySelector("#invite-code")'),'关闭邀请窗口');
    assert.equal(await evaluate('document.querySelector("#side-people").hidden'),true,'邀请按钮不影响下拉展开状态');
    await click('#side-members-toggle');await click('#side-people [data-person="u2"]');
    await waitFor(()=>evaluate('document.querySelector("#sidebar [data-view=personal]").classList.contains("active")'),'点击成员进入个人时间线');
    assert.equal(await evaluate('document.querySelector("#side-people").hidden'),false,'切换页面后保留展开状态');
    await navigate('work');await click('#side-members-toggle');
    console.log('PASS: leader-only task creation and all-member scope, member-only own tasks, collapsible member list and preserved member/invitation controls');
  }else if(process.argv.includes('--task-submission-only')){
    await navigate('work');
    assert.equal((await text()).includes('历史会议分工'),false,'工作分工不显示历史会议分工区域');
    await navigate('journal');
    assert.equal(await evaluate('!!document.querySelector(".journal-drafts")'),false,'工作日志不显示我的草稿区域');
    assert.equal(await evaluate('!!document.querySelector("[data-action=new-log]")'),true,'保留新增工作日志入口');
    await navigate('work');
    const deliverable=path.join(temp,'optional-deliverable.txt');await writeFile(deliverable,'验收成果附件');
    for(const mode of ['note-only','existing-log','attachment']){
      const task=await createTask(`浏览器验收-可选材料-${mode}`);
      await loginAs('worker2');await navigate('work');await submitTask(task);
      if(await evaluate('!!document.querySelector("#modal-layer .modal")'))await click('#modal-layer [data-action="close-modal"]');
      const log=mode==='existing-log'?await createLog('保留的任务工作日志',[task.id]):null;
      await submitForAcceptance(task,mode==='attachment'?deliverable:null);
      const submitted=(await pageApi('/api/state')).tasks.find(item=>item.id===task.id);assert.equal(submitted.status,'待验收');
      assert.equal(submitted.submissions[0].logVersions.length,0,'提交验收不再关联工作日志');
      if(log)assert.ok((await pageApi('/api/state')).logs.some(item=>item.id===log.id),'原有任务工作日志保留');
      assert.equal(submitted.submissions[0].artifacts.length,mode==='attachment'?1:0);
      await acceptTask(task);
    }
    console.log('PASS: removed log association, preserved task logs, note-only submission, optional file upload and leader acceptance');
  }else if(process.argv.includes('--navigation-only')){
    await navigate('meetings');
    assert.equal(await evaluate('document.querySelector("#page-content h1").textContent'),'会议安排');
    assert.equal(await evaluate('document.querySelectorAll("#sidebar [data-view=meetings]").length'),1);
    assert.equal(await evaluate('!!document.querySelector("#sidebar [data-view=meetings]").closest(".sub-nav")'),false,'会议安排为一级导航');
    assert.equal(await evaluate('!!document.querySelector("#sidebar [data-nav-toggle=meeting-detail]")'),false,'移除外层会议详情');
    assert.equal(await evaluate('document.querySelectorAll("#nav-panel-meeting-schedule [data-meeting-section]").length'),4,'会议安排保留四个子项');
    assert.equal(await evaluate('document.querySelector("#nav-panel-meeting-schedule").hidden'),true,'列表页隐藏单场会议子项');
    const meeting=await pageApi('/api/meetings','POST',{title:'导航验收会议',topic:'核对会议各页面入口',date:'2026-12-15',start:'14:00',end:'15:00',format:'线下',location:'会议室',hostId:'u1',attendeeIds:['u1','u2']});
    assert.ok(meeting.id,JSON.stringify(meeting));
    await reloadPage();await navigate('meetings');
    assert.equal(await evaluate('document.querySelector("#meeting-count").textContent'),'1');
    await click(`[data-open-meeting="${meeting.id}"]`);
    await waitFor(()=>evaluate('!document.querySelector("#nav-panel-meeting-schedule").hidden'),'打开会议后展示子项');
    assert.equal(await evaluate('!!document.querySelector(".meeting-page-tabs")'),false,'子项保留在左侧');
    for(const section of ['audio','files','history','overview']){
      await click(`#sidebar [data-meeting-section="${section}"]`);await expectVisible(`[data-meeting-page="${section}"]`);
      assert.equal(await evaluate(`document.querySelector('#sidebar [data-meeting-section="${section}"]').classList.contains('active')`),true);
    }
    await click('[data-nav-toggle="meeting-schedule"]');
    assert.equal(await evaluate('document.querySelector("#nav-panel-meeting-schedule").hidden'),true,'会议子项可收起');
    await click('[data-nav-toggle="meeting-schedule"]');
    assert.equal(await evaluate('document.querySelector("#nav-panel-meeting-schedule").hidden'),false,'会议子项可展开');
    await click('#sidebar [data-view=meetings]');await expectVisible('.meeting-table-panel');
    assert.equal(await evaluate('document.querySelector("#nav-panel-meeting-schedule").hidden'),true,'返回列表隐藏单场会议子项');
    assert.equal(await evaluate('document.querySelector("#sidebar [data-view=meetings]").classList.contains("active")'),true);
    console.log('PASS: top-level meeting schedule, four sidebar subsections, collapse/expand, count, active state and return to list');
  }else if(process.argv.includes('--work-layout-only')){
    await navigate('work');
    assert.equal(await evaluate('!!document.querySelector(".work-with-agenda .heading-actions [data-action=new-log]")'),false,'工作分工顶部移除写工作日志');
    assert.equal(await evaluate('document.querySelectorAll(".task-scope-switch [data-action=task-scope]").length'),2,'任务范围使用两个固定选项');
    assert.equal(await evaluate('document.querySelector("[data-task-scope=all]").getAttribute("aria-pressed")'),'true');
    await setValue('#task-status-filter','已取消');
    await click('[data-task-scope="mine"]');
    assert.equal(await evaluate('document.querySelector("[data-task-scope=mine]").getAttribute("aria-pressed")'),'true');
    assert.equal(await evaluate('document.querySelector("[data-task-scope=mine]").textContent'),'我负责的任务');
    assert.equal(await evaluate('document.querySelector("#task-owner-filter").disabled'),true,'本人范围不能混选其他负责人');
    assert.equal(await evaluate('document.querySelector("#task-owner-filter").value'),'u1');
    await click('[data-action="show-task-history"]');await expectVisible('#modal-layer .work-card');
    assert.deepEqual(await evaluate('[...document.querySelectorAll("#modal-layer [data-task]")].map(e=>e.dataset.task)'),['layout-mine'],'本人范围只显示本人任务');
    await click('.modal-close');await waitFor(()=>evaluate('!document.querySelector("#modal-layer .modal")'),'关闭本人任务');
    await click('[data-task-scope="all"]');
    assert.equal(await evaluate('document.querySelector("[data-task-scope=all]").textContent'),'全部成员任务');
    assert.equal(await evaluate('document.querySelector("#task-owner-filter").disabled'),false);
    assert.equal(await evaluate('document.querySelector("#task-status-filter").value'),'已取消','切换范围保留状态筛选');
    await click('[data-action="show-task-history"]');await expectVisible('#modal-layer .work-card');
    assert.deepEqual((await evaluate('[...document.querySelectorAll("#modal-layer [data-task]")].map(e=>e.dataset.task)')).sort(),['layout-4','layout-mine'],'全部成员范围包含双方任务');
    await click('.modal-close');await waitFor(()=>evaluate('!document.querySelector("#modal-layer .modal")'),'关闭全部成员任务');
    for(const status of ['全部状态','待处理','进行中','待验收','已完成','已取消']){
      await setValue('#task-status-filter',status);
      const label='查看全部任务';
      assert.ok((await evaluate('document.querySelector("[data-action=show-task-history]").textContent')).startsWith(label));
      await click('[data-action="show-task-history"]');await expectVisible('#modal-layer .work-card');
      assert.equal(await evaluate('document.querySelector(".modal-head h2").textContent'),'全部任务');
      await click('.modal-close');await waitFor(()=>evaluate('!document.querySelector("#modal-layer .modal")'),'关闭任务列表');
    }
    for(const width of [1823,1100,390]){
      await cdpSend('Emulation.setDeviceMetricsOverride',{width,height:1000,deviceScaleFactor:1,mobile:false});
      const layout=await evaluate(`(()=>{const box=document.querySelector('.work-agenda-sidebar'),date=box.querySelector('.compact-agenda-date'),add=box.querySelector('[data-action="new-todo"]'),rect=box.getBoundingClientRect(),dr=date.getBoundingClientRect(),ar=add.getBoundingClientRect();return{header:!!box.querySelector('.compact-agenda-head'),dateFirst:box.firstElementChild===date,label:!!date.querySelector('label>span:not(.date-field)'),addText:add.textContent,addHeight:ar.height,addRight:ar.right,boxRight:rect.right,addTop:ar.top,settingsBottom:box.querySelector('.compact-agenda-settings').getBoundingClientRect().bottom,dateTop:dr.top,boxTop:rect.top}})()`);
      assert.equal(layout.header,false);assert.equal(layout.dateFirst,true);assert.equal(layout.label,false);
      assert.ok(layout.addText.includes('添加待办'));assert.ok(layout.addHeight>=44);
      assert.ok(layout.boxRight-layout.addRight<25);assert.ok(layout.addTop>=layout.settingsBottom);
      assert.ok(layout.dateTop-layout.boxTop<25);
    }
    const before=await evaluate('document.querySelector("#todo-date").value');
    await click('.work-agenda-sidebar [data-action="todo-day-next"]');
    await waitFor(()=>evaluate(`document.querySelector('#todo-date').value!==${JSON.stringify(before)}`),'日期切换正常');
    await click('.work-agenda-sidebar [data-action="todo-day-prev"]');
    await waitFor(()=>evaluate(`document.querySelector('#todo-date').value===${JSON.stringify(before)}`),'日期切回');
    await click('.work-agenda-sidebar [data-action="new-todo"]');await expectVisible('#todo-form');
    await setValue('#todo-form [name=title]','布局验收新增待办');await click('[data-action="submit-modal"]');
    await waitFor(()=>evaluate('!document.querySelector("#todo-form")'),'待办创建成功');
    assert.equal(await evaluate('document.querySelector("#page-content h1").textContent'),'工作分工','新增待办后留在工作分工页面');
    assert.equal(await evaluate('document.querySelector("#sidebar [data-view=work]").classList.contains("active")'),true,'左侧工作分工保持选中');
    assert.ok((await evaluate('document.querySelector(".work-agenda-sidebar").innerText')).includes('布局验收新增待办'),'右侧显示已保存待办');
    const savedTodo=(await pageApi('/api/todos')).find(item=>item.title==='布局验收新增待办');assert.ok(savedTodo);
    await click(`.work-agenda-sidebar .compact-agenda-item:has([data-schedule-id="${savedTodo.id}"]) > summary`);
    await click(`[data-schedule-id="${savedTodo.id}"] [data-action="todo-edit"]`);await expectVisible('#todo-form');
    await setValue('#todo-form [name=title]','布局验收修改待办');await click('[data-action="submit-modal"]');
    await waitFor(()=>evaluate('!document.querySelector("#todo-form")'),'待办修改成功');
    assert.equal(await evaluate('document.querySelector("#page-content h1").textContent'),'工作分工','编辑待办后也留在工作分工页面');
    assert.equal(await evaluate('document.querySelector("#task-status-filter").value'),'已取消','保存待办保留任务筛选');
    assert.ok((await evaluate('document.querySelector(".work-agenda-sidebar").innerText')).includes('布局验收修改待办'),'右侧显示修改后的待办');
    console.log('PASS: status-specific task labels and dialogs, date at top, no duplicate heading/date, larger bottom-right add button, date navigation and todo creation');
  }else{
  await navigate('journal');
  assert.equal(await evaluate('!!document.querySelector(".journal-drafts")'),false,'日志页不显示草稿区域');
  await click('[data-action="new-log"]');await expectVisible('#log-form');
  assert.equal(await evaluate('document.querySelector("[data-action=submit-modal]").textContent'),'发布日志','保留工作日志发布入口');
  await click('.modal-close');await waitFor(()=>evaluate('!document.querySelector("#log-form")'),'关闭写日志界面');
  if(process.argv.includes('--drafts-only')){console.log('PASS: removed journal draft panel and preserved log publishing entry');}else{
  const assignmentGroups=await evaluate(`(()=>{const original=state.assignments;state.assignments=[{id:'legacy-a',content:'重复工作内容',ownerId:'u2',owner:'组员乙'},{id:'legacy-b',content:'重复工作内容',ownerId:'u3',owner:'组员丙'}];const html=renderUnlinkedJournalGroups([{id:'legacy-log-a',link:'重复工作内容',authorId:'u2',author:'组员乙'},{id:'legacy-log-b',link:'重复工作内容',authorId:'u3',author:'组员丙'}]);state.assignments=original;const root=document.createElement('div');root.innerHTML=html;return [...root.querySelectorAll('.journal-assignment-group')].map(x=>x.dataset.assignmentId).sort()})()`);assert.deepEqual(assignmentGroups,['legacy-a','legacy-b'],'同名历史分工日志按作者关联，不能串到另一成员的分工组');
   assert.equal(await evaluate('!!document.querySelector(".journal-drafts")'),false,'我的草稿区域已移除');await navigate('work');
  // Required-field validation is enforced in the real browser form.
  await click('[data-action="new-task"]');await expectVisible('#task-create-form');await click('[data-action="submit-modal"]');
  assert.equal(await evaluate('document.querySelector("#task-create-form")?.checkValidity()'),false,'缺必填信息应阻止浏览器表单提交');await click('.modal-close');
  const attachmentGood=path.join(temp,'task-reference.md'),attachmentBad=path.join(temp,'unsupported.zip');await writeFile(attachmentGood,'验收用任务参考附件\n');await writeFile(attachmentBad,'not a supported archive');
  const attachmentTask=await createTask('浏览器验收-任务参考附件','u2','p1',[attachmentGood]);let attachmentState=await pageApi('/api/state');const referenceFile=attachmentState.files.find(x=>x.taskId===attachmentTask.id);assert.ok(referenceFile,'成功上传的任务附件应保存为任务资料');assert.ok((await evaluate(`document.querySelector('[data-task="${attachmentTask.id}"]')?.innerText`)).includes('task-reference.md'),'任务卡片显示已保存附件');
  await click('[data-action="new-task"]');await expectVisible('#task-create-form');await setValue('#task-create-form [name=title]','浏览器验收-附件失败提示');await setHtml('#task-create-form [data-rich-editor="task"]','<p>用于验证上传错误反馈。</p>');await setValue('#task-create-form [name=ownerId]','u2');await setValue('#task-create-form [name=dueAt]',new Date(Date.now()+3*86400000).toISOString().slice(0,16));await setValue('#task-create-form [name=acceptance]','失败不作为成功附件记录');await chooseFile('#task-create-form [name=taskAttachments]',attachmentBad);await click('[data-action="submit-modal"]');await waitFor(()=>evaluate('[...document.querySelectorAll(".toast.error")].some(x=>x.textContent.includes("附件未全部上传"))'),'任务附件上传失败提示');const failedUploadState=await pageApi('/api/state');const failedUploadTask=failedUploadState.tasks.find(x=>x.title==='浏览器验收-附件失败提示');assert.ok(failedUploadTask,'附件失败时应明确保留已经创建的主任务');assert.ok(!failedUploadState.files.some(x=>x.taskId===failedUploadTask.id),'上传失败不得显示为成功附件');await reloadPage();await navigate('work');
  const noChild=await createTask('浏览器验收-无子任务','u2');
  const withChild=await createTask('浏览器验收-未完成子任务','u2');
  await createTask('浏览器验收-多任务A','u2');await createTask('浏览器验收-多任务B','u2');
  await loginAs('worker2');await navigate('work');
  const ownerTasks=await pageApi('/api/state');const multiA=ownerTasks.tasks.find(x=>x.title==='浏览器验收-多任务A'),multiB=ownerTasks.tasks.find(x=>x.title==='浏览器验收-多任务B');
   // Task links toggle on and off; new logs autosave privately and use the shared in-app confirmation.
   await navigate('journal');await click('[data-action="new-log"]');await expectVisible('#log-form');await setValue('#log-form [name=title]','浏览器验收-自动草稿及选择取消');await setValue('#log-form [name=logType]','任务日志');await setHtml('#log-form [data-rich-editor="log"]','<p>用于检查草稿自动保存。</p>');await click(`#log-form input[name="taskIds"][value="${multiA.id}"]`);await click(`#log-form input[name="taskIds"][value="${multiB.id}"]`);await click(`#log-form input[name="taskIds"][value="${multiA.id}"]`);assert.deepEqual(await evaluate(`[...document.querySelectorAll('#log-form input[name="taskIds"]:checked')].map(x=>x.value)`),[multiB.id],'再次点击已选任务可取消关联');await waitFor(async()=>((await pageApi('/api/state')).logDrafts||[]).some(d=>d.title==='浏览器验收-自动草稿及选择取消'),'新日志自动保存为服务端草稿');await evaluate('window.__nativeConfirmCalls=0;window.confirm=()=>{window.__nativeConfirmCalls++;return true}');await click('.modal-close');await expectVisible('.compact-confirm');assert.ok((await text()).includes('未发布内容已自动保存到草稿'),'离开提示应使用统一站内确认框');assert.equal(await evaluate('window.__nativeConfirmCalls'),0,'离开草稿不调用浏览器原生 confirm');await click('[data-action="app-dialog-cancel"]');assert.equal(await evaluate('!!document.querySelector("#log-form")'),true,'取消离开后编辑内容仍在');await click('.modal-close');await expectVisible('.compact-confirm');await click('[data-action="app-dialog-accept"]');await waitFor(()=>evaluate('!document.querySelector("#log-form")'),'关闭已自动保存的日志草稿');await navigate('journal');assert.equal(await evaluate('!!document.querySelector(".journal-drafts")'),false,'自动保存后也不显示草稿区域');const autosavedDraft=(await pageApi('/api/state')).logDrafts.find(d=>d.title==='浏览器验收-自动草稿及选择取消');assert.ok(autosavedDraft,'自动草稿刷新后仍保存');assert.deepEqual(autosavedDraft.taskIds,[multiB.id],'草稿保存实际勾选关联');await pageApi('/api/logs/drafts','DELETE',{id:autosavedDraft.id});await waitFor(async()=>!((await pageApi('/api/state')).logDrafts||[]).some(d=>d.id===autosavedDraft.id),'用户可删除自动草稿');await navigate('work');
  await submitTask(noChild);const noChildLog=await createLog('浏览器日志-无子任务',[noChild.id]);await submitForAcceptance(noChild);await acceptTask(noChild);await loginAs('worker2');await navigate('journal');assert.ok(await evaluate('!!document.querySelector(".journal-unlinked")'),'已完成任务日志应在日志页可找到');await click('.journal-unlinked>summary');assert.ok(await evaluate(`!!document.querySelector('[data-log="${noChildLog.id}"]')`),'展开项目日常日志后应显示已结束任务的日志');await navigate('work');
  await loginAs('worker2');await navigate('work');
  await click(`[data-task-subtask="${withChild.id}"]`);await expectVisible('#subtask-create-form');await setValue('#subtask-create-form [name=title]','乙的私有未完成步骤');await setValue('#subtask-create-form [name=description]','不向其他成员公开');await setValue('#subtask-create-form [name=plannedAt]',await evaluate('localDate()'));await click('[data-action="submit-modal"]');await waitFor(()=>evaluate('!document.querySelector("#subtask-create-form")'),'私有子任务创建');let subtaskState=await pageApi('/api/state');let privateSubtask=subtaskState.personalSubtasks.find(x=>x.taskId===withChild.id&&x.title==='乙的私有未完成步骤');assert.ok(privateSubtask,'浏览器保存按钮应创建私有子任务');await evaluate("currentView='work';render()");await waitFor(()=>evaluate('!!document.querySelector("#page-content")'),'打开今日安排视图');assert.ok((await text()).includes('乙的私有未完成步骤'),'本人计划在当天的子任务应出现在今日安排');await navigate('personal');assert.ok(!(await text()).includes('乙的私有未完成步骤'),'私人子任务不得进入个人时间线');assert.equal(await evaluate('!!document.querySelector(".personal-private-panel")'),false,'个人时间线不应再渲染私有子任务面板');await navigate('work');
  await click(`[data-task="${withChild.id}"] [data-subtask-edit="${privateSubtask.id}"]`);await expectVisible('#subtask-edit-form');await setValue('#subtask-edit-form [name=description]','修改后仍仅本人可见');await setValue('#subtask-edit-form [name=order]','4');await click('[data-action="submit-modal"]');await waitFor(()=>evaluate('!document.querySelector("#subtask-edit-form")'),'子任务编辑保存');subtaskState=await pageApi('/api/state');privateSubtask=subtaskState.personalSubtasks.find(x=>x.id===privateSubtask.id);assert.equal(privateSubtask.description,'修改后仍仅本人可见');assert.equal(privateSubtask.order,4);
  await setValue(`[data-subtask-status="${privateSubtask.id}"]`,'进行中');await waitFor(async()=>((await pageApi('/api/state')).personalSubtasks.find(x=>x.id===privateSubtask.id)?.status==='进行中'),'子任务状态开始');await setValue(`[data-subtask-status="${privateSubtask.id}"]`,'待处理');await waitFor(async()=>((await pageApi('/api/state')).personalSubtasks.find(x=>x.id===privateSubtask.id)?.status==='待处理'),'子任务状态恢复');
  await click(`[data-task-subtask="${withChild.id}"]`);await setValue('#subtask-create-form [name=title]','浏览器验收-删除子任务');await click('[data-action="submit-modal"]');await waitFor(()=>evaluate('!document.querySelector("#subtask-create-form")'),'删除测试子任务创建');subtaskState=await pageApi('/api/state');const deleteSubtask=subtaskState.personalSubtasks.find(x=>x.taskId===withChild.id&&x.title==='浏览器验收-删除子任务');await click(`[data-subtask-delete="${deleteSubtask.id}"]`);await waitFor(async()=>!(await pageApi('/api/state')).personalSubtasks.some(x=>x.id===deleteSubtask.id),'子任务删除');assert.ok((await pageApi('/api/state')).personalSubtaskHistory.some(x=>x.subtaskId===deleteSubtask.id&&x.action==='delete'),'删除操作保留私有操作记录');
  await submitTask(withChild);const imageUpload=await evaluate(`(async()=>{const raw=atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j6n8AAAAASUVORK5CYII='),bytes=Uint8Array.from(raw,c=>c.charCodeAt(0)),form=new FormData();form.append('file',new File([bytes],'acceptance.png',{type:'image/png'}));form.append('kind','log');form.append('recordId','');const r=await fetch('/api/editor-images',{method:'POST',headers:{'X-Project-Id':'p1'},body:form});return {status:r.status,data:await r.json()}})()`);assert.equal(imageUpload.status,201,JSON.stringify(imageUpload.data));const rich=`<h2><strong>富文本交付证据</strong></h2><p>包含加粗内容与图片。</p><img alt="e2e-image" src="${imageUpload.data.url}">`;
  const multiLog=await createLog('浏览器日志-多任务富文本',[withChild.id,multiA.id,multiB.id],rich);assert.deepEqual(new Set(multiLog.taskIds),new Set([withChild.id,multiA.id,multiB.id]));
  const deliverable=path.join(temp,'browser-deliverable.md');await writeFile(deliverable,'浏览器验收成果附件');await submitForAcceptance(withChild,deliverable);await acceptTask(withChild);await loginAs('worker2');
  const workerState=await pageApi('/api/state');assert.equal(workerState.tasks.find(x=>x.id===withChild.id)?.status,'已完成',JSON.stringify(workerState.tasks.map(x=>[x.id,x.title,x.status])));assert.equal(workerState.personalSubtasks.find(x=>x.taskId===withChild.id)?.status,'待处理',JSON.stringify(workerState.personalSubtasks));
  await navigate('work');await waitFor(()=>evaluate(`(document.querySelectorAll('[data-task="${multiA.id}"] [data-open-log]').length===1)&&(document.querySelectorAll('[data-task="${multiB.id}"] [data-open-log]').length===1)`),'多任务日志各显示一次');
  // Edit-draft restoration uses the author/project/log scoped cache across a full page reload.
  const logGroupSummary=`.journal-independent-log:has([data-log="${multiLog.id}"]) > summary`;await navigate('journal');await waitFor(()=>evaluate(`!!document.querySelector(${JSON.stringify(logGroupSummary)})`),'日志关联任务分组');await click(logGroupSummary);await waitFor(()=>evaluate(`!!document.querySelector('[data-log="${multiLog.id}"] [data-action="edit-log"]')`),'日志编辑入口');assert.equal(await evaluate(`document.querySelectorAll('[data-log="${multiLog.id}"] [data-open-task]').length`),3,'日志详情反向显示全部关联任务且不重复');assert.equal(await evaluate(`document.querySelectorAll('[data-log="${multiLog.id}"] a[href^="/api/export?kind=log"]').length`),2,'作者可导出自己的日志');assert.equal(await evaluate(`new URL(document.querySelector('[data-log="${multiLog.id}"] a[href^="/api/export?kind=log"]').href).searchParams.get('projectId')`),'p1','导出链接必须携带当前项目');await loginAs('leader1');await navigate('journal');await waitFor(()=>evaluate(`!!document.querySelector(${JSON.stringify(logGroupSummary)})`),'组长查看成员日志');await click(logGroupSummary);assert.equal(await evaluate(`document.querySelectorAll('[data-log="${multiLog.id}"] a[href^="/api/export?kind=log"]').length`),0,'组长不能导出他人日志');await loginAs('worker2');await navigate('journal');await waitFor(()=>evaluate(`!!document.querySelector(${JSON.stringify(logGroupSummary)})`),'作者重新查看日志');await click(logGroupSummary);await waitFor(()=>evaluate(`!!document.querySelector('[data-log="${multiLog.id}"] [data-action="edit-log"]')`),'重新显示作者日志编辑入口');await click(`[data-log="${multiLog.id}"] [data-action="edit-log"]`);await expectVisible('#log-form');await setValue('#log-form [name=title]','浏览器日志-编辑草稿恢复');await setHtml('#log-form [data-rich-editor="log"]','<p>刷新后恢复的未保存编辑。</p>');
  const draftKey=await evaluate(`localStorage.getItem('log-draft:u2:p1:${multiLog.id}')`);assert.ok(draftKey,'日志编辑草稿应按用户、项目和日志编号缓存');await reloadPage();await waitFor(()=>evaluate('!!document.querySelector("#page-content")'),'登录会话恢复');const afterReloadState=await pageApi('/api/state');assert.equal(afterReloadState.tasks.find(x=>x.id===noChild.id)?.status,'已完成','刷新后主任务状态持久');assert.ok(afterReloadState.logs.some(x=>x.id===multiLog.id),'刷新后日志关联持久');
  await navigate('journal');await waitFor(()=>evaluate(`!!document.querySelector('.journal-independent-log:has([data-log="${multiLog.id}"]) > summary')`),'日志关联任务分组');await click(`.journal-independent-log:has([data-log="${multiLog.id}"]) > summary`);await click(`[data-log="${multiLog.id}"] [data-action="edit-log"]`);await expectVisible('#log-form');assert.equal(await evaluate('document.querySelector("#log-form [name=title]").value'),'浏览器日志-编辑草稿恢复');assert.match(await evaluate('document.querySelector("#log-form [data-rich-editor=log]").innerText'),/刷新后恢复/);await click('.modal-close');
   // DOCX includes rich body and embedded image, and can be parsed by python-docx.
  const bytesResult=await evaluate(`fetch('/api/export?kind=log&id=${multiLog.id}&format=docx',{headers:{'X-Project-Id':'p1'}}).then(async r=>({status:r.status,b64:btoa(String.fromCharCode(...new Uint8Array(await r.arrayBuffer())))}))`);
  assert.equal(bytesResult.status,200,'DOCX 导出请求成功');const docx=Buffer.from(bytesResult.b64,'base64');if(process.env.ACCEPTANCE_DOCX_OUTPUT)await writeFile(path.resolve(process.env.ACCEPTANCE_DOCX_OUTPUT),docx);
  const docxCheck=spawnSync('python',['-c','import io,sys,zipfile;from docx import Document;b=sys.stdin.buffer.read();z=zipfile.ZipFile(io.BytesIO(b));d=Document(io.BytesIO(b));text="\\n".join(p.text for p in d.paragraphs);print(text);print("IMAGES="+str(len(d.inline_shapes)));print("BOLD="+str(any(r.bold for p in d.paragraphs for r in p.runs)))'],{input:docx,encoding:'utf8'});
  assert.equal(docxCheck.status,0,docxCheck.stderr);assert.match(docxCheck.stdout,/富文本交付证据/);assert.match(docxCheck.stdout,/浏览器验收-多任务A/);assert.match(docxCheck.stdout,/浏览器验收-多任务B/);assert.match(docxCheck.stdout,/IMAGES=1/);assert.match(docxCheck.stdout,/BOLD=True/);
  await loginAs('peer3');await navigate('journal');await click('[data-action="new-log"]');await expectVisible('#log-form');assert.equal(await evaluate('document.querySelector("#log-form [name=title]").value'),'','另一账号不得恢复组员乙的本地草稿');assert.ok(!(await evaluate('document.querySelector("#log-form [data-rich-editor=log]").innerText')).includes('刷新后恢复'));await click('.modal-close');
  await loginAs('leader1');await navigate('work');const cycleTask=await createTask('浏览器验收-退回撤回重开恢复','u2');await loginAs('worker2');await navigate('work');await submitTask(cycleTask);const cycleLog=await createLog('浏览器日志-状态流转',[cycleTask.id]);await submitForAcceptance(cycleTask);
  await loginAs('leader1');await navigate('work');const pendingCycle=(await pageApi('/api/state')).tasks.find(task=>task.id===cycleTask.id);assert.equal((await pageApi('/api/tasks/action','POST',{id:cycleTask.id,version:pendingCycle.version,action:'return',reason:'尚需补充边界验证',revisionRequest:'补上异常与恢复路径的验证结果'})).status,'进行中','后台退回功能保留');await evaluate('load()');
  await loginAs('worker2');await navigate('work');await submitForAcceptance(cycleTask);await click(`[data-task="${cycleTask.id}"] [data-task-action="withdraw"]`);await expectVisible('#task-action-form');await setValue('#task-action-form [name=reason]','撤回补充附件');await click('[data-action="submit-modal"]');await waitFor(()=>evaluate('!document.querySelector("#task-action-form")'),'提交撤回');let cycleState=await pageApi('/api/state');assert.equal(cycleState.tasks.find(x=>x.id===cycleTask.id).status,'进行中');assert.ok(cycleState.tasks.find(x=>x.id===cycleTask.id).submissions.at(-1)?.withdrawnAt||cycleState.tasks.find(x=>x.id===cycleTask.id).submissions[0]?.withdrawnAt);
  await submitForAcceptance(cycleTask);await acceptTask(cycleTask);
  await click('[data-action="show-task-history"]');await click(`#modal-layer [data-task="${cycleTask.id}"] [data-task-action="reopen"]`);await expectVisible('#task-action-form');await setValue('#task-action-form [name=reason]','后续发现新的补充需求');await click('[data-action="submit-modal"]');await waitFor(()=>evaluate('!document.querySelector("#task-action-form")'),'重新打开');
  await click(`[data-task="${cycleTask.id}"] [data-task-action="cancel"]`);await expectVisible('#task-action-form');await setValue('#task-action-form [name=reason]','范围调整取消');await click('[data-action="submit-modal"]');await waitFor(()=>evaluate('!document.querySelector("#task-action-form")'),'取消任务');
  await click('[data-action="show-task-history"]');await click(`#modal-layer [data-task="${cycleTask.id}"] [data-task-action="restore"]`);await expectVisible('#task-action-form');await setValue('#task-action-form [name=reason]','需求重新排期，恢复执行');await click('[data-action="submit-modal"]');await waitFor(()=>evaluate('!document.querySelector("#task-action-form")'),'恢复任务');cycleState=await pageApi('/api/state');const cycled=cycleState.tasks.find(x=>x.id===cycleTask.id);assert.equal(cycled.status,'待处理');assert.equal(cycled.submissions.length,3);assert.equal(cycled.acceptanceHistory.filter(x=>x.result==='退回').length,1);assert.equal(cycled.acceptanceHistory.filter(x=>x.result==='通过').length,1);
  // Search, status, owner, priority, due-date and overdue filters run against rendered cards.
  await loginAs('leader1');await navigate('work');
  await setValue('#work-search','浏览器验收-多任务A');await waitFor(()=>evaluate(`document.querySelectorAll('.work-card[data-task]').length===1`),'标题搜索');
  await setValue('#work-search','');await setValue('#task-overdue-filter','');
  await evaluate(`(()=>{const e=document.querySelector('#task-overdue-filter');e.checked=true;e.dispatchEvent(new Event('change',{bubbles:true}))})()`);
  await waitFor(()=>evaluate(`document.querySelectorAll('.work-card[data-task]').length===1&&document.querySelector('.work-card[data-task]')?.innerText.includes('验收逾期筛选样本')`),'逾期筛选');
  await evaluate(`(()=>{document.querySelector('#task-overdue-filter').checked=false;document.querySelector('#task-overdue-filter').dispatchEvent(new Event('change',{bubbles:true}));const e=document.querySelector('#task-status-filter');e.value='已完成';e.dispatchEvent(new Event('change',{bubbles:true}));const p=document.querySelector('#task-priority-filter');p.value='P1';p.dispatchEvent(new Event('change',{bubbles:true}));const o=document.querySelector('#task-owner-filter');o.value='u2';o.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  await waitFor(()=>evaluate(`[...document.querySelectorAll('.work-card[data-task]')].every(x=>x.innerText.includes('已完成')&&x.innerText.includes('P1'))`),'状态、优先级和负责人筛选');
  await evaluate(`(()=>{const e=document.querySelector('#task-status-filter');e.value='全部状态';e.dispatchEvent(new Event('change',{bubbles:true}));const p=document.querySelector('#task-priority-filter');p.value='全部优先级';p.dispatchEvent(new Event('change',{bubbles:true}));const o=document.querySelector('#task-owner-filter');o.value='全部成员';o.dispatchEvent(new Event('change',{bubbles:true}));const d=document.querySelector('#task-due-filter');d.value='2025-01-01';d.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  await waitFor(()=>evaluate(`document.querySelectorAll('.work-card[data-task]').length===1`),'截止日期筛选');
  await setValue('#task-due-filter','');await evaluate(`(()=>{const e=document.querySelector('#task-sort');e.value='due';e.dispatchEvent(new Event('change',{bubbles:true}))})()`);const taskRows=(await pageApi('/api/state')).tasks,activeTasks=taskRows,dueOrder=await evaluate('[...document.querySelectorAll(".work-card[data-task]")].map(x=>x.dataset.task)'),expectedDue=activeTasks.slice().sort((a,b)=>String(a.dueAt||'9999').localeCompare(String(b.dueAt||'9999'))).map(x=>x.id);assert.deepEqual(dueOrder,expectedDue,'截止日期排序与当前任务列表一致');await evaluate(`(()=>{const e=document.querySelector('#task-sort');e.value='created';e.dispatchEvent(new Event('change',{bubbles:true}))})()`);const createdOrder=await evaluate('[...document.querySelectorAll(".work-card[data-task]")].map(x=>x.dataset.task)'),expectedCreated=activeTasks.slice().sort((a,b)=>String(b.createdAt||'').localeCompare(String(a.createdAt||''))).map(x=>x.id);assert.deepEqual(createdOrder,expectedCreated,'创建时间排序与当前任务列表一致');
  await setValue('#task-due-filter','');const reassignmentTask=await createTask('浏览器验收-改派保留私有拆分','u2');await loginAs('worker2');await navigate('work');await click(`[data-task-subtask="${reassignmentTask.id}"]`);await setValue('#subtask-create-form [name=title]','改派后原负责人私有项');await click('[data-action="submit-modal"]');await waitFor(()=>evaluate('!document.querySelector("#subtask-create-form")'),'改派样本子任务保存');
  await loginAs('leader1');await navigate('work');await click(`[data-task="${reassignmentTask.id}"] [data-task-action="reassign"]`);await expectVisible('#task-action-form');await setValue('#task-action-form [name=ownerId]','u3');await setValue('#task-action-form [name=reason]','浏览器验收改派');await click('[data-action="submit-modal"]');await waitFor(()=>evaluate('!document.querySelector("#task-action-form")'),'改派保存');
  await loginAs('worker2');await navigate('work');assert.equal(await evaluate(`!!document.querySelector('[data-task="${reassignmentTask.id}"] [data-task-action="start"]')`),false,'改派后旧负责人没有执行入口');assert.ok((await evaluate(`document.querySelector('[data-task="${reassignmentTask.id}"]')?.innerText`)).includes('改派后原负责人私有项'),'原负责人仍可只读查看自己的私有拆分');
  await loginAs('peer3');await navigate('work');assert.ok(!(await evaluate(`document.querySelector('[data-task="${reassignmentTask.id}"]')?.innerText`)).includes('改派后原负责人私有项'),'新负责人看不到旧负责人的私有拆分');await submitTask(reassignmentTask);
  // Same user has independent roles in the two projects; role controls update after an actual project-menu click.
  await loginAs('leader1');const snakeMeeting=await pageApi('/api/meetings','POST',{title:'时间线验收会议',topic:'验证蛇形主线',date:new Date().toISOString().slice(0,10),start:'09:00',end:'10:00',format:'线下',location:'验收会议室',hostId:'u1',attendeeIds:['u1','u2','u3']},'p1');assert.ok(snakeMeeting.id,'可创建时间线验收会议');await pageApi('/api/focus-marks','POST',{targetType:'meeting',targetId:snakeMeeting.id,scope:'team',stars:3,timelineJoined:'yes',note:''},'p1');await reloadPage();await navigate('timeline');await waitFor(()=>evaluate(`[...document.querySelectorAll('.snake-meeting-node')].some(x=>x.innerText.includes('时间线验收会议'))`),'蛇形时间线会议节点加载');const publicTimeline=await text();assert.ok(publicTimeline.includes('时间线验收会议'),'项目蛇形时间线显示三星会议节点');assert.ok(!publicTimeline.includes('乙的私有未完成步骤')&&!publicTimeline.includes('改派后原负责人私有项'),'项目时间线不泄露私有子任务');await evaluate(`(()=>{const node=document.querySelector('.snake-open-proxy[data-open-meeting=\"${snakeMeeting.id}\"]')?.closest('.snake-meeting-node');node?.dispatchEvent(new MouseEvent('dblclick',{bubbles:true,detail:2}));return !!node})()`);await waitFor(()=>evaluate(`document.querySelector('#page-content h1')?.textContent==='时间线验收会议'`),'蛇形节点双击进入会议详情');
   await loginAs('worker2');


   await loginAs('peer3');
  await navigate('work');assert.equal(await evaluate('!!document.querySelector("[data-action=new-task]")'),false,'p1 组员不可见创建主任务入口');
  await selectProject('p2');await navigate('work');assert.equal(await evaluate('!!document.querySelector("[data-action=new-task]")'),true,'p2 组长可见创建主任务入口');const p2ExportLog=await pageApi('/api/logs','POST',{title:'浏览器验收-p2导出项目路由',logType:'项目日常日志',text:'验证导出链接使用当前项目。',date:new Date().toISOString().slice(0,10),taskIds:[]},'p2');assert.ok(p2ExportLog.id,'p2 可创建项目日志');await reloadPage();await navigate('journal');await setValue('#log-search','验证导出链接使用当前项目');await waitFor(()=>evaluate(`!!document.querySelector('[data-log="${p2ExportLog.id}"] a[href*="kind=log"]')`),'筛选后的p2日志导出链接');const p2ExportHref=await evaluate(`document.querySelector('[data-log="${p2ExportLog.id}"] a[href*="kind=log"]').href`);assert.equal(new URL(p2ExportHref).searchParams.get('projectId'),'p2','非首个项目的导出链接必须携带当前项目');assert.equal(await evaluate(`fetch(${JSON.stringify(p2ExportHref)}).then(r=>r.status)`),200,'点击项目内日志导出不应落到账号的首个项目');await navigate('work');
  const leaderState=await pageApi('/api/state','GET',null,'p1');assert.equal(leaderState.personalSubtasks.length,0,'p1 组员看不到他人的私有子任务');assert.ok(!JSON.stringify(leaderState).includes('乙的私有未完成步骤'));
  const preTransferTask=await createTask('浏览器验收-转让后历史保留','u3','p2');await navigate('members');await click('[data-leader-transfer="u2"]');await expectVisible('[data-action="app-dialog-accept"]');await click('[data-action="app-dialog-accept"]');await waitFor(async()=>{const s=await pageApi('/api/state','GET',null,'p2');return s.people.find(p=>p.id==='u2')?.role==='组长'&&s.people.find(p=>p.id==='u3')?.role==='组员'},'组长转让完成');let transferredState=await pageApi('/api/state','GET',null,'p2');assert.equal(transferredState.people.filter(p=>p.role==='组长').length,1);assert.equal(transferredState.tasks.find(t=>t.id===preTransferTask.id)?.createdById,'u3');assert.equal(transferredState.tasks.find(t=>t.id===preTransferTask.id)?.ownerId,'u3');assert.equal(await evaluate('!!document.querySelector("[data-action=new-task]")'),false,'转让后的原组长界面失去组长入口');
  await loginAs('worker2');await navigate('work');assert.equal(await evaluate('!!document.querySelector("[data-action=new-task]")'),true,'新组长获得管理入口');await selectProject('p1');await navigate('work');assert.equal(await evaluate('!!document.querySelector("[data-action=new-task]")'),false,'新组长在另一项目仍按组员角色授权');await selectProject('p2');await navigate('work');assert.equal(await evaluate('!!document.querySelector("[data-action=new-task]")'),true,'切回组长项目后恢复该项目组长入口');
  await click(`[data-task="${preTransferTask.id}"] [data-task-action="cancel"]`);await expectVisible('#task-action-form');await setValue('#task-action-form [name=reason]','角色转让验收样本清理');await click('[data-action="submit-modal"]');await waitFor(()=>evaluate('!document.querySelector("#task-action-form")'),'取消角色转让验收样本');
  const archiveBlocker=await createTask('浏览器验收-归档阻塞','u1','p2');await navigate('projects');await click('[data-project-select="p2"]');await waitFor(()=>evaluate(`document.querySelector('[data-action="archive-selected-project"]')?.disabled===false`),'项目归档按钮可用');await click('[data-action="archive-selected-project"]');await expectVisible('[data-action="app-dialog-accept"]');await click('[data-action="app-dialog-accept"]');await waitFor(()=>evaluate('[...document.querySelectorAll(".toast.error")].some(x=>x.textContent.includes("未结束主任务"))'),'存在未结束主任务时服务端拒绝归档');
  await navigate('members');await click('[data-member-remove="u1"]');await expectVisible('[data-action="app-dialog-accept"]');await click('[data-action="app-dialog-accept"]');await waitFor(()=>evaluate('[...document.querySelectorAll(".toast.error")].some(x=>x.textContent.includes("请先改派或取消"))'),'移除成员的活动任务阻断提示');assert.ok((await pageApi('/api/state','GET',null,'p2')).people.some(p=>p.id==='u1'),'有未结束任务时成员保留在项目内');
  await navigate('work');await click(`[data-task="${archiveBlocker.id}"] [data-task-action="cancel"]`);await expectVisible('#task-action-form');await setValue('#task-action-form [name=reason]','归档与移除成员验收清理');await click('[data-action="submit-modal"]');await waitFor(()=>evaluate('!document.querySelector("#task-action-form")'),'取消归档阻塞任务');await navigate('members');await click('[data-member-remove="u1"]');await expectVisible('[data-action="app-dialog-accept"]');await click('[data-action="app-dialog-accept"]');await waitFor(async()=>!(await pageApi('/api/state','GET',null,'p2')).people.some(p=>p.id==='u1'),'移除成员完成');await loginAs('leader1');const removedAccess=await evaluate(`fetch('/api/state',{headers:{'X-Project-Id':'p2'}}).then(r=>r.status)`);assert.equal(removedAccess,403,'移出项目后旧成员不能再读取项目');await loginAs('worker2');await selectProject('p2');await navigate('projects');await click('[data-project-select="p2"]');await waitFor(()=>evaluate(`document.querySelector('[data-action="archive-selected-project"]')?.disabled===false`),'项目归档按钮可用');await click('[data-action="archive-selected-project"]');await expectVisible('[data-action="app-dialog-accept"]');await click('[data-action="app-dialog-accept"]');await waitFor(async()=>{const s=await pageApi('/api/state','GET',null,'p2');return s.project.status==='已归档'},'归档成功');await navigate('work');assert.equal(await evaluate('!!document.querySelector("[data-action=new-task]")'),false,'归档后界面关闭任务创建入口');assert.equal(await evaluate(`!!document.querySelector('[data-task="${archiveBlocker.id}"] [data-task-action]')`),false,'归档后不提供任务操作入口');
  console.log(JSON.stringify({result:'PASS',browser:'Chrome headless (CDP mouse clicks)',scenarios:['AC-01 cross-project role isolation and leader transfer with historical actors preserved','AC-02 required browser form validation, assignment and task attachment success/failure','AC-05/21/22/23 transition, return, withdraw, reopen, cancel and restore','AC-07/08 submission with none/incomplete subtasks','AC-09/10/11 private subtask create, edit, delete, reorder, show in today agenda only and state boundary','AC-12/13 reassignment and private split boundary','AC-14/15 multi-task log links shown bidirectionally once; duplicate legacy assignment names stay with the correct author; ended task logs remain visible','AC-16 local draft reload/account isolation, task checkbox toggle, server autosave/delete and unified confirmation','AC-19 DOCX metadata, rich text and embedded image','AC-24 search/filters/sorting/overdue and task order','AC-25 public timeline and personal history exclude private subtasks','AC-26 active-task archive block and archived read-only UI','AC-27 active task blocks member removal; removed member loses project access','login has no horizontal overflow at 720px/701px; work, journal and personal pages at 390px/768px'],docx:{bytes:docx.length,pythonDocx:'opened',images:1,bold:true}},null,2));
  }
  }
}catch(error){console.error(error.stack||error);console.error('E2E_SERVER_OUTPUT',server?server.stdout.read()?.toString()||'':'');process.exitCode=1}
finally{
  if(cdp){try{await cdpSend('Browser.close')}catch{}try{cdp.close()}catch{}}
  for(const child of [chrome,server])if(child&&child.exitCode===null){child.kill();await new Promise(resolve=>child.once('exit',resolve))}
  const resolved=path.resolve(temp);if(resolved.startsWith(path.resolve(os.tmpdir())+path.sep)){for(let attempt=0;attempt<5;attempt++){try{await rm(resolved,{recursive:true,force:true});break}catch(error){if(error.code!=='EBUSY'||attempt===4)throw error;await sleep(500)}}}
}
