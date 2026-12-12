/* Run against the working tree, or include a git-archive baseline with BASELINE_DIR
 * and POST_CONFLUENCE_DIR. Uses public live inputs only when LIVE_URL is supplied.
 * PW_ENGINE=webkit MOBILE=1 exercises WebKit at an iPhone viewport/DPR. */
const assert=require('node:assert/strict'),path=require('node:path');
const {createServer}=require('node:http'),{readFile}=require('node:fs/promises');
const pw=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const mobile=process.env.MOBILE==='1',engine=process.env.PW_ENGINE||'chromium';
const fixtureOnly=!process.env.LIVE_URL;
const roots={fixed:path.join(__dirname,'..')};
if(process.env.BASELINE_DIR)roots.before=process.env.BASELINE_DIR;
if(process.env.POST_CONFLUENCE_DIR)roots.regression=process.env.POST_CONFLUENCE_DIR;
const server=createServer(async(req,res)=>{
 const [,version,file]=new URL(req.url,'http://localhost').pathname.split('/');
 if(!roots[version]||!/^[a-z0-9][a-z0-9.-]*\.(html|js)$/.test(file??''))return res.writeHead(404).end();
 try{res.writeHead(200,{'Content-Type':file.endsWith('.html')?'text/html; charset=utf-8':'text/javascript; charset=utf-8'}).end(await readFile(path.join(roots[version],file)))}
 catch{res.end();}
});
function install({mock,cold}){
 const original=window.WebSocket,latest=new Map(),rows=[],fmt=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
 const ids=['price','decisionSpot'],canvasIds=/^(?:liveC|c)(1|5|15)$/;
 let lastPrice=null,latestSocket,disconnected=false;
 window.__latency={rows,calls:[],summary:()=>({scroll:document.documentElement.scrollWidth,width:innerWidth,disconnected})};
 function match(e){
  const seen=performance.now(), wall=Date.now();let m;
  try{m=JSON.parse(e.data)}catch{return}
  if(m.type!=='match'||m.product_id!=='BTC-USD')return;
  const value=Number(m.price);
  if(!Number.isFinite(value)||wall-Date.parse(m.time)>10000)return;
  // Live BTC tape includes repeated prices. Measure changed prices only; do
  // not count a same-price match as an observable text change.
  if(value===lastPrice)return;
  lastPrice=value;
  const row={sequence:m.trade_id,value,seen,exchangeToBrowser:wall-Date.parse(m.time),chart:{}};
  rows.push(row);latest.set(fmt.format(value),row);latest.set(value.toFixed(2),row);
 }
 if(mock){
  window.WebSocket=class extends EventTarget{
   constructor(url){super();this.url=url;if(url.includes('coinbase')){latestSocket=this;this.addEventListener('message',match);}setTimeout(()=>this.onopen?.(),0);}
   send(){}
   close(){}
   trade(m){const e=new MessageEvent('message',{data:JSON.stringify(m)});this.dispatchEvent(e);this.onmessage?.(e);}
  };
  window.__latency.push=(id,p,age=80)=>latestSocket.trade({type:'match',product_id:'BTC-USD',time:new Date(Date.now()-age).toISOString(),price:String(p),size:'.01',side:id%2?'buy':'sell',trade_id:id});
  window.__latency.disconnect=()=>{disconnected=true;latestSocket.onclose?.();};
  const realFetch=window.fetch;
  const historyGate=cold?new Promise(resolve=>{window.__latency.releaseHistory=resolve}):Promise.resolve();
  window.fetch=(input,init)=>{
   const u=new URL(typeof input==='string'?input:input.url,location.href);
   if(u.hostname==='api.exchange.coinbase.com'&&u.pathname.endsWith('/candles')){
    const step=+u.searchParams.get('granularity'),end=Date.parse(u.searchParams.get('end'))/1000;
    return historyGate.then(()=>new Response(JSON.stringify(Array.from({length:75},(_,i)=>[Math.floor(end/step)*step-i*step,49955,50050,50000,50003,3]))));
   }
   if(u.hostname==='api.exchange.coinbase.com'&&u.pathname.endsWith('/book'))
    return Promise.resolve(new Response(JSON.stringify({bids:[['49999','1']],asks:[['50001','2']]})));
   return realFetch(input,init);
  };
 }else{
  window.WebSocket=class extends original{
   constructor(...args){super(...args);if(String(args[0]).includes('coinbase'))this.addEventListener('message',match);}
  };
 }
 const desc=Object.getOwnPropertyDescriptor(Node.prototype,'textContent');
 Object.defineProperty(Node.prototype,'textContent',{...desc,set(value){
  desc.set.call(this,value);
  if(ids.includes(this.id)){
   const r=latest.get(String(value).replace(/^BTC spot /,''));
   if(r&&r[this.id]===undefined){
    r[this.id]=performance.now()-r.seen;
    if(this.id==='price')requestAnimationFrame(()=>{if(latest.get(fmt.format(lastPrice))===r)r.textByFrame=performance.now()-r.seen;});
   }
  }
 }});
 const fill=CanvasRenderingContext2D.prototype.fillText;
 CanvasRenderingContext2D.prototype.fillText=function(str,...args){
  fill.call(this,str,...args);
  const frame=canvasIds.exec(this.canvas.id)?.[1];
  if(!frame||!String(str).startsWith('BTC '))return;
  const r=latest.get(str.slice(4));
  if(r&&r.chart[frame]===undefined)r.chart[frame]=performance.now()-r.seen;
 };
}
const stats=xs=>{
 const s=xs.filter(Number.isFinite).sort((a,b)=>a-b);
 const at=q=>s.length?+s[Math.ceil(s.length*q)-1].toFixed(2):null;
 return {n:s.length,p50:at(.5),p95:at(.95),max:at(1)};
};
(async()=>{
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const base='http://127.0.0.1:'+server.address().port+'/';
 const settings=engine==='chromium'&&process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH,args:['--no-sandbox','--disable-dev-shm-usage']}:{};
 if(!fixtureOnly&&process.env.BROWSER_PROXY)settings.proxy={server:process.env.BROWSER_PROXY};
 const browser=await pw[engine].launch(settings);
 try{
  const variants=fixtureOnly?Object.keys(roots):['live'];
  for(const v of variants){
   const context=mobile?{...pw.devices['iPhone 13'],defaultBrowserType:undefined}:{viewport:{width:1440,height:900}};
   if(!fixtureOnly&&process.env.BROWSER_PROXY&&process.env.TEST_PROXY_CA==='1')context.ignoreHTTPSErrors=true;
   const page=await browser.newPage(context);
   const errors=[];page.on('pageerror',e=>errors.push(e.message));
   await page.addInitScript(install,{mock:fixtureOnly,cold:v==='fixed'});
   if(fixtureOnly)await page.route('https://cdn.jsdelivr.net/**',r=>r.abort());
   await page.goto(fixtureOnly?base+v+'/market-mechanics.html':process.env.LIVE_URL,{waitUntil:'domcontentloaded'});
   if(v==='fixed'){
    await page.evaluate(()=>__latency.push(999,50000.77));
    assert.equal(await page.locator('#price').textContent(),'$50,000.77');
    await page.waitForFunction(()=>Object.keys(__latency.rows[0].chart).length===3);
    assert.match(await page.locator('#m1').textContent(),/insufficient|Loading/);
    await page.evaluate(()=>__latency.releaseHistory());
   }
   await page.waitForFunction(()=>document.getElementById('m1')?.textContent.includes('RVOL')&&!document.getElementById('m1').textContent.includes('insufficient'), undefined, {timeout:12000});
   if(mobile)await page.locator('#c1').scrollIntoViewIfNeeded();
   if(fixtureOnly){
    await page.evaluate(async()=>{
     if(window.BTCConfluenceUI){const trade=BTCConfluenceUI.trade;BTCConfluenceUI.trade=t=>{if(t.tradeId)__latency.calls.push(t.tradeId);return trade(t)}}
     for(let i=0;i<64;i++){
      __latency.push(1000+i,50001+i/100);
      await new Promise(r=>setTimeout(r,42));
     }
     // Stress chart range and verify duplicate IDs cannot alter the displayed price.
     __latency.push(1064,50312.34);
     __latency.push(1064,55000);
    });
    await page.waitForTimeout(1100);
   }else await page.waitForTimeout(15000);
   const {rows,summary,calls}=await page.evaluate(()=>({rows:__latency.rows,summary:__latency.summary(),calls:__latency.calls}));
   const seen=fixtureOnly?rows.filter(r=>r.sequence>=1000&&r.sequence<1064):rows;
   const report={engine,mobile,version:v,changedTrades:seen.length,exchangeToBrowser:stats(seen.map(r=>r.exchangeToBrowser)),headlineDOM:stats(seen.map(r=>r.price)),headlineFrame:stats(seen.map(r=>r.textByFrame)),decisionPriceDOM:stats(seen.map(r=>r.decisionSpot)),chart:Object.fromEntries([1,5,15].map(f=>[f,stats(seen.map(r=>r.chart[f]))]))};
   console.log(JSON.stringify(report));
   assert.deepEqual(errors,[]);
   assert.ok(summary.scroll<=summary.width+1,'horizontal overflow');
   if(v==='fixed'){
    assert.equal(seen.length,64);assert.deepEqual(calls,Array.from({length:65},(_,i)=>1000+i));
    for(const measure of [report.headlineDOM,report.decisionPriceDOM,...Object.values(report.chart)]){
     assert.ok(measure.p95<100,JSON.stringify(measure));
    }
    assert.equal(report.headlineDOM.n,64);assert.equal(report.decisionPriceDOM.n,64);
    for(const m of Object.values(report.chart))assert.ok(m.n>=48,JSON.stringify(m));
    assert.equal(await page.locator('#price').textContent(),'$50,312.34');
    assert.equal(await page.locator('#decisionSpot').textContent(),'BTC spot $50,312.34');
    assert.equal(Object.keys(rows.find(r=>r.value===50312.34).chart).length,3);
    const candles=await page.evaluate(()=>[1,5,15].every(f=>data[f].at(-1).h===50312.34&&data[f].at(-1).c===50312.34&&data[f].at(-1).final===false));
    assert.ok(candles,'every open candle uses the observed trade');
    await page.evaluate(()=>__latency.disconnect());
    assert.match(await page.locator('#price').textContent(),/delayed/);
    await page.waitForTimeout(1600);
    await page.evaluate(()=>__latency.push(1065,50004.67));
    assert.equal(await page.locator('#price').textContent(),'$50,004.67');
   }else if(v==='live'){
    assert.ok(seen.length>3,'live Coinbase WebSocket did not deliver enough observed price changes');
    assert.ok(report.headlineDOM.n>=4);
   }
   await page.close();
  }
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>server.close());
