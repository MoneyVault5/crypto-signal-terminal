/* Local Chromium fixture against the real terminal markup; no production writes. */
const assert=require('node:assert/strict');
const {createServer}=require('node:http');
const {readFile}=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const root=path.resolve(__dirname,'..');
const files=new Set(['market-mechanics.html','decision-engine.js','btc-decision-journal.js','btc-decision-ui.js','btc-paper-validation.js']);
const server=createServer(async (req,res)=>{
 const file=new URL(req.url,'http://localhost').pathname.slice(1);
 if(!files.has(file)){res.writeHead(404).end();return;}
 res.writeHead(200,{'content-type':file.endsWith('.html')?'text/html; charset=utf-8':'text/javascript; charset=utf-8'});
 res.end(await readFile(path.join(root,file)));
});
const w=Date.UTC(2026,11,9,21,0), curr=w+185000;
const sample={now:curr,spot:50024,sourceAt:curr-100,receivedAt:curr-50,
 frames:{1:{fresh:true,kind:'support',stage:'confirmed',entry:50020,invalidation:49985,opposing:50065,started:w+2000,confirmedAt:w+180000},5:{fresh:true,trend:'Higher highs / higher lows'},15:{fresh:true,trend:'Higher highs / higher lows'}},
 lastClosed:{close:50022,closedAt:w+180000},pivots:{resistance:[50110,50140,50065],support:[49980,49960]},
 flowShare:.32,contract:{source:'kalshi',ticker:'KXBTC15M-26DEC091515-15',strike:50001,windowStart:w,windowEnd:w+900000}};
(async()=>{
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const origin='http://127.0.0.1:'+server.address().port;
 const browser=await chromium.launch(process.env.CHROMIUM_PATH?{
  executablePath:process.env.CHROMIUM_PATH,args:['--no-sandbox','--disable-dev-shm-usage']
 }:{});
 try{
  for(const width of [1440,390]){
   const page=await browser.newPage({viewport:{width,height:900}});
   const errors=[];page.on('pageerror',error=>errors.push(error.message));
   await page.route('**/*',route=>route.request().url().startsWith(origin)?route.continue():route.abort());
   await page.clock.install({time:new Date(curr)});
   await page.clock.pauseAt(new Date(curr+50));
   await page.addInitScript(()=>{
    window.__writes=[];window.__alerts=0;
    window.AudioContext=class {
      state='suspended';currentTime=1;destination={};
      async resume(){this.state='running'}
      createOscillator(){return {frequency:{},connect(){},start(){window.__alerts++},stop(){}}}
      createGain(){return {gain:{setValueAtTime(){},exponentialRampToValueAtTime(){}},connect(){}}}
    };
    window.supabase={createClient:()=>({auth:{onAuthStateChange:cb=>cb('INITIAL_SESSION',{test:true}),initialize:async()=>({})},
      from:name=>({insert:async row=>{window.__writes.push({name,...row});return {status:201}}})})};
   });
   await page.goto(origin+'/market-mechanics.html');
   const update=async (item,enabled=false)=>page.evaluate(({item,enabled})=>window.BTCDecisionUI.update(item,enabled),{item,enabled});
   const state=()=>page.locator('#decisionPanel').getAttribute('data-state');
   assert.equal(await page.locator('#swFrames > div').count(),3);
   assert.equal(await page.evaluate(()=>document.querySelector('#swFrames').nextElementSibling.id),'decisionPanel');
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
   await page.locator('#decisionPractice').click();
   assert.equal(await page.locator('#demoHeadline').innerText(),'WAIT');
   for(const expected of ['ENTER AT $50,020.00 — UP','ENTER NOW — UP','HOLD','TAKE PROFIT NOW — TP1','TAKE PROFIT NOW — TP2','TAKE PROFIT NOW — TP3']){
    await page.locator('#demoNext').click();assert.equal(await page.locator('#demoHeadline').innerText(),expected);
   }
   await page.locator('#demoReset').click();
   for(let i=0;i<3;i++)await page.locator('#demoNext').click();
   await page.locator('#demoFail').click();
   assert.equal(await page.locator('#demoHeadline').innerText(),'EXIT NOW — SETUP FAILED');
   await page.getByRole('button',{name:'Back to live'}).click();
   assert.equal(await page.evaluate(()=>window.BTCDecisionUI.prepareResearch().events.length),0);
   await update({...sample,sourceAt:curr-31000});
   assert.equal(await state(),'STALE');assert.match(await page.locator('#decisionFresh').innerText(),/stale/);
   await update({...sample,sourceAt:curr-15000});
   assert.equal(await state(),'WAIT');assert.match(await page.locator('#decisionFresh').innerText(),/delayed/);
   await update({...sample,frames:{...sample.frames,1:{...sample.frames[1],stage:'retest'}}});
   assert.equal(await state(),'ENTER_AT');
   await update({...sample,flowShare:-.65});
   assert.equal(await state(),'NO_ENTRY');
   await page.locator('#decisionVisual').check();
   await page.locator('#decisionAudio').check();
   await update(sample);
   assert.equal(await state(),'ENTER_NOW');
   assert.match(await page.locator('#decisionHeadline').innerText(),/ENTER NOW.*UP/);
   const alerts=await page.evaluate(()=>window.__alerts);
   assert.equal(alerts,1);
   assert.equal(await page.locator('#decisionAlert').isVisible(),true);
   await update(sample);
   assert.equal(await page.evaluate(()=>window.__alerts),alerts);
   assert.match(await page.locator('#decisionContract').innerText(),/\$50,001/);
   assert.equal(await page.evaluate(()=>window.BTCDecisionUI.prepareResearch().events.length),0);
   await page.locator('#mmCapture').click();
   await update(sample,true);
   await page.locator('#decisionTake').click();
   assert.equal(await state(),'HOLD');
   assert.match(await page.locator('#decisionEntry').innerText(),/50,020.*50,024/);
   await update({...sample,pivots:{resistance:[50999]},spot:50120},true);
   assert.equal(await state(),'TP');
   assert.match(await page.locator('#decisionTargets').innerText(),/TP1.*50,065.*TP2.*50,110.*TP3.*50,140/);
   const tracked=await page.evaluate(()=>window.BTCDecisionUI.prepareResearch().events);
   for(const mode of ['manual','model'])assert.ok(tracked.some(e=>e.mode===mode&&e.targetHit===2));
   assert.ok(tracked.some(e=>e.status==='MARK_TAKEN'));
   await update({...sample,now:curr+56000,spot:49970,sourceAt:curr+55950,receivedAt:curr+55960,lastClosed:{close:49975,closedAt:w+240000}},true);
   assert.equal(await state(),'FAILED');
   await update({...sample,now:curr+90000,spot:50180},true);
   assert.equal(await state(),'STALE');
   await page.evaluate(async ({item})=>{
    spot=item.spot;lastTrade=Date.now()-100;coinbaseReceivedAt=Date.now()-50;cbFeed.ready=()=>true;
    historyAt=Date.now(); data[1]=[{t:(item.now-item.now%60000)/1000-60,o:item.spot,h:item.spot,l:item.spot,c:item.spot,v:1,final:true}];
    await mmSave();
   },{item:sample});
   const writes=await page.evaluate(()=>window.__writes);
   assert.equal(writes.length,1);assert.equal(writes[0].name,'btc_mechanics_snapshots');
   assert.equal(writes[0].payload.decisionResearch.version,2);
   assert.equal(writes[0].payload.decisionResearch.strategyBuild,"decision-validation-2026-12-09a");
   assert.ok(writes[0].payload.decisionResearch.events.some(e=>e.mode==='model'));
   assert.ok(writes[0].payload.decisionResearch.events.some(e=>e.decisionId&&e.evidence?.engineInputs?.frames?.[1]?.confirmedAt));
   assert.ok(Buffer.byteLength(JSON.stringify(writes[0].payload))<11000);
   await page.locator('#decisionClear').click();
   assert.ok(await page.locator('#decisionClear').isHidden());
   await page.locator('#mmCapture').click();
   assert.equal(await page.evaluate(()=>window.BTCDecisionUI.researchStats().pending),0);
   assert.deepEqual(errors,[]);
   console.log(width+'px: real markup, decision transitions, frozen levels, opt-in journal and mock capture passed');
   await page.close();
  }
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>server.close());
