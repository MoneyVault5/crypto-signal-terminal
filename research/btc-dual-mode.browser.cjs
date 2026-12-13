/* Controlled entry/exit fixtures and switch latency. Supply LIVE_URL for a live spot smoke test. */
const assert=require('node:assert/strict'),http=require('node:http'),fs=require('node:fs/promises'),path=require('node:path');
const pw=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const engine=process.env.PW_ENGINE||'chromium',live=process.env.LIVE_URL;
const server=http.createServer(async(req,res)=>{
 const f=new URL(req.url,'http://localhost').pathname.slice(1);
 if(!/^[a-z0-9.-]+\.(html|js)$/.test(f))return res.writeHead(404).end();
 try{const body=await fs.readFile(path.join(__dirname,'..',f));res.writeHead(200,{'content-type':f.endsWith('js')?'text/javascript':'text/html'}).end(body);}
 catch{res.writeHead(404).end();}
});
function fixtures(){
 const s=[],realFetch=window.fetch;
 window.WebSocket=class{
  constructor(url){this.url=url;s.push(this);setTimeout(()=>this.onopen?.(),0);}
  send(){} close(){}
 };
 window.sockets=s;
 window.push=(trade_id,price)=>s.find(x=>x.url.includes('coinbase')).onmessage({data:JSON.stringify({
  type:'match',product_id:'BTC-USD',trade_id,time:new Date().toISOString(),price:String(price),size:'.05',side:'sell'
 })});
 window.fetch=(input,init)=>{
  const u=new URL(typeof input==='string'?input:input.url,location.href);
  if(u.hostname==='api.exchange.coinbase.com'){
   if(u.pathname.endsWith('/candles')){
    const f=Number(u.searchParams.get('granularity')),t=Math.floor(Date.now()/1000/f)*f;
    return Promise.resolve(Response.json(Array.from({length:120},(_,i)=>[t-i*f,49900,50100,50000,50010,4])));
   }
   if(u.pathname.endsWith('/book'))return Promise.resolve(Response.json({bids:[['49999','1']],asks:[['50001','2']]}));
  }
  return realFetch(input,init);
 };
}
(async()=>{
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 let b;
 try{
  const proxy=process.env.BROWSER_PROXY;
  b=await pw[engine].launch({...((proxy)?{proxy:{server:proxy}}:{}),...(process.env.CHROMIUM_PATH&&engine==='chromium'?{executablePath:process.env.CHROMIUM_PATH,args:['--no-sandbox']}:{})});
  const context=engine==='webkit'?{...pw.devices['iPhone 13'],defaultBrowserType:undefined}:{viewport:{width:1440,height:1000}};
  if(proxy)context.ignoreHTTPSErrors=true;
  const page=await b.newPage(context),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  if(!live){await page.addInitScript(fixtures);await page.route('https://cdn.jsdelivr.net/**',r=>r.abort());}
  const seen=[];page.on('websocket',ws=>seen.push(ws.url()));
  await page.goto(live||'http://127.0.0.1:'+server.address().port+'/market-mechanics.html',{waitUntil:'domcontentloaded'});
  await page.locator('#decisionHeadline').waitFor({state:'visible'});
  if(!live)await page.evaluate(()=>push(10,50000));else await page.waitForFunction(()=>!!document.querySelector('#price')?.textContent.match(/\$/),undefined,{timeout:35000});
  const initial=live?seen.length:await page.evaluate(()=>sockets.length);
  await page.locator('#modeHour').click();
  assert.equal(await page.locator('#decisionHeadline').isVisible(),false);
  await page.locator('#hourHeadline').waitFor({state:'visible'});
  assert.equal(await page.locator('#hourFrames .swTile').count(),5);
  await page.locator('#c60').waitFor({state:'visible'});await page.locator('#c240').waitFor({state:'visible'});
  if(live){
   await page.waitForFunction(()=>document.querySelector('#hourTrend240').textContent!=='Waiting for closed candles',undefined,{timeout:30000});
   await page.locator('#mode15').click();assert.equal(await page.locator('#c240').isVisible(),false);
   await page.locator('#modeHour').click();
   console.log(JSON.stringify({engine,live:true,price:await page.locator('#hourSpot').textContent(),sockets:seen.length,initial,trend4h:await page.locator('#hourTrend240').textContent()}));
   assert.equal(seen.length,initial,'mode toggles must not reconnect');
  }else{
   const speed=await page.evaluate(()=>{const t=performance.now();push(11,50001.23);return [document.querySelector('#hourSpot').textContent,performance.now()-t]});
   assert.equal(speed[0],'BTC spot $50,001.23');assert.ok(speed[1]<100);
   await page.evaluate(()=>{
    const original=BTCHourly.evaluate;
    BTCHourly.evaluate=x=>{
     const out=original(x);
     if(window.__arm){window.__arm=false;out.entry={direction:'LONG',sign:1,eligible:true,score:8,grade:'A−',key:'browser-fixture',
      end:Date.now()+3600000,targets:[50002,50003,50004],invalid:49999,reason:'Fixture confirmation'};}
     return out;
    };
    window.__arm=true;
   });
   await page.waitForFunction(()=>document.querySelector('#hourHeadline').textContent.includes('ENTER NOW'));
   const fixed=await page.locator('#hourTake').textContent();
   await page.locator('#mode15').click();
   assert.equal(await page.locator('#c60').isVisible(),false);
   await page.evaluate(()=>push(12,50002.10));
   await page.locator('#modeHour').click();
   assert.match(await page.locator('#hourHeadline').textContent(),/TAKE PROFIT NOW · TP1/);
   assert.equal(await page.locator('#hourTake').textContent(),fixed);
   await page.evaluate(()=>push(13,49998.9));
   assert.match(await page.locator('#hourHeadline').textContent({timeout:3000}),/TP1|SETUP FAILED/);
   await page.waitForFunction(()=>document.querySelector('#hourHeadline').textContent.includes('SETUP FAILED'));
   await page.locator('#hourReport summary').click();
   assert.match(await page.locator('#hourReportBody').textContent(),/1 signals/);
   assert.equal(await page.evaluate(()=>sockets.length),initial);
   console.log(JSON.stringify({engine,live:false,immediateTradeHandlerMs:speed[1],modeSwitchSocketCount:initial,backgroundTp1:true,failedExit:true}));
  }
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
  assert.deepEqual(errors,[]);
 }finally{await b?.close();await new Promise(r=>server.close(r));}
})().catch(e=>{console.error(e);process.exitCode=1;});
