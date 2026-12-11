/* Exercise real app markup and isolated signal store with deterministic market fixtures. No hosted writes. */
const assert=require('node:assert/strict'), {createServer}=require('node:http'), {readFile}=require('node:fs/promises'), path=require('node:path');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const allowed=new Set(['market-mechanics.html','decision-engine.js','btc-decision-journal.js','btc-paper-validation.js','btc-decision-ui.js',
  'confluence-score.js','btc-signal-tracker.js','btc-signal-accuracy.js','btc-confluence-ui.js']);
const server=createServer(async(req,res)=>{
 const p=new URL(req.url,'http://localhost').pathname.slice(1);if(!allowed.has(p))return res.writeHead(404).end();
 res.writeHead(200,{'Content-Type':p.endsWith('.html')?'text/html; charset=utf-8':'text/javascript; charset=utf-8'}).end(await readFile(path.join(__dirname,'..',p)));
});
const w=Date.UTC(2026,11,11,12), c=w+180000, now=c+2500;
const fixture={now,spot:50015,sourceAt:now-220,receivedAt:now-100,
 frames:{1:{fresh:true,kind:'support',stage:'confirmed',started:w+60000,testedAt:w+62000,awayAt:w+80000,retestAt:w+150000,confirmedAt:c,
  level:50000,entry:50010,invalidation:49990,opposing:50090},5:{fresh:true,trend:'Higher highs / higher lows'},15:{fresh:true,trend:'Higher highs / higher lows'}},
 lastClosed:{close:50014,closedAt:c},closed1m:[{close:50004,closedAt:c-60000},{close:50014,closedAt:c}],
 pivots:{support:[49980],resistance:[50095,50100]},flowShare:.4,flowEvidence:{buyBTC:7,sellBTC:3,coverageSeconds:60},
 integrity:{coinbase:'fresh',flowReady:true},contract:null};
(async()=>{
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+server.address().port;
 const browser=await chromium.launch(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH,args:['--no-sandbox','--disable-dev-shm-usage']}:{});
 try{
  for(const width of [390,1440]){
   const page=await browser.newPage({viewport:{width,height:900}}), errors=[];
   page.on('pageerror',e=>errors.push(e.message));
   await page.route('**/*',r=>r.request().url().startsWith(origin)?r.continue():r.abort());
   await page.clock.install({time:new Date(now)});await page.clock.pauseAt(new Date(now+50));
   await page.addInitScript(()=>{
    window.__saved=[];
    window.__auth={user:{id:'fixture'}};
    const select={order(){return this},range:async()=>({data:window.__saved.map(x=>({payload:x.payload}))})};
    window.__client={auth:{onAuthStateChange:fn=>fn('INITIAL_SESSION',window.__auth),initialize:async()=>({})},from:name=>({
      upsert:async(rows,opts)=>{if(name!=='btc_spot_signal_events_v1'||!opts.ignoreDuplicates)throw Error('bad destination');window.__saved.push(...rows);return{};},
      select:()=>select,insert:async()=>({status:201})})};
    window.supabase={createClient:()=>window.__client};
   });
   await page.goto(origin+'/market-mechanics.html');assert.equal(await page.locator('#swFrames > div').count(),3);
   assert.equal(await page.locator('#decisionPanel #confluencePanel').count(),1);
   assert.equal(await page.locator('#decisionFlowBuy').count(),1);
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
   await page.locator('#decisionPractice').click();await page.locator('#demoNext').click();
   await page.getByRole('button',{name:'Back to live'}).click();
   assert.equal(await page.evaluate(()=>window.BTCConfluenceUI.stats().events),0);
   await page.locator('#mmCapture').click();
   const update=x=>page.evaluate(x=>window.BTCConfluenceUI.update(x,window.__auth,true,window.__client),x);
   await update(fixture);
   assert.match(await page.locator('#conInstruction').innerText(),/ENTER NOW.*UP/);
   assert.match(await page.locator('#conGeometry').innerText(),/50,015.*50,010.*TP1.*50,090.*TP2.*50,095.*TP3.*50,100.*49,990/);
   await page.locator('#conWhy summary').click();await update({...fixture,now:now+100});
   assert.equal(await page.locator('#conRules li').count(),22);
   assert.equal(await page.evaluate(()=>window.__saved.filter(e=>e.event_type==='OPEN').length),1);
   await page.evaluate(now=>window.BTCConfluenceUI.trade({now:now+4000,sourceAt:now+3990,receivedAt:now+4000,spot:50115,tradeId:120}),now);
   await page.clock.setSystemTime(new Date(now+4500));
   await update({...fixture,now:now+4500,sourceAt:now+3990,receivedAt:now+4000,spot:50115,pivots:{resistance:[51000]}});
   assert.match(await page.locator('#conInstruction').innerText(),/TAKE PROFIT NOW.*TP3/);
   assert.match(await page.locator('#conGeometry').innerText(),/TP1.*50,090/);
   assert.doesNotMatch(await page.locator('#conGeometry').innerText(),/51,000/);
   await page.clock.setSystemTime(new Date(now+20000));
   await update({...fixture,now:now+20000});
   assert.equal(await page.evaluate(()=>window.__saved.filter(e=>e.event_type==='FINAL').length),1);
   const look=await page.evaluate(()=>window.__saved.find(e=>e.event_type==='FINAL').payload);
   assert.equal(look.source,'live');assert.equal(look.ticker,null);
   assert.equal(look.followThroughIntegrity,'censored');assert.equal(look.references.momentum,'UP');
   await page.locator('#conReportButton').click();
   await page.locator('#conReportBody').getByText(/1 finalized setup/).waitFor();
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
   assert.deepEqual(errors,[]);
   console.log(width+'px: real markup, isolated demo, automatic quote-free capture, frozen targets, censored expiry, separate mock private store and report passed');
   await page.close();
  }
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>server.close());
