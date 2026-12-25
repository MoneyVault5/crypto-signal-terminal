'use strict';
const PBASE='https://gateway.polymarket.us', pstate={frames:{5:{},15:{}},loading:false,token:0,timer:null,nowTimer:null,history:[],range:15,refError:'',flow:[],socket:null,retry:null};
const cents=x=>Number.isFinite(x)?Math.round(x*100)+'¢':'—';
const pnum=x=>x===null||x===undefined||x===''?NaN:Number(x);
function slugFor(frame,time=Date.now()){
 const d=new Date(Math.floor(time/(frame*60000))*frame*60000).toISOString();
 return 'btc-updown-'+frame+'m-'+d.slice(0,10)+'-'+d.slice(11,16).replace(':','')+'z';
}
async function pget(path){
 const r=await fetch(PBASE+path,{credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(4500)}); if(!r.ok)throw Error('Public feed HTTP '+r.status);return r.json();
}
function parseMarket(event,frame,now){
 const e=event?.event;if(!e||e.slug!==slugFor(frame,now)||e.live!==true||!e.active||e.closed)throw Error('Current event unavailable');
 const m=e.markets?.find(x=>x.assetPriceTerms?.asset?.symbol==='btc'&&x.assetPriceTerms?.horizon===frame+'m'), t=m?.assetPriceTerms;
 if(!m||!t||t.indexSymbol!=='BRTI'||t.marketType!=='ASSET_PRICE_MARKET_TYPE_UP_DOWN'||m.slug!=='cpc-'+e.slug||m.status!=='MARKET_STATUS_OPEN')throw Error('Market terms unavailable');
 const start=Date.parse(t.windowStart),end=Date.parse(t.windowEnd),strike=pnum(t.priceToBeat?.value);
 if(!Number.isFinite(start)||!Number.isFinite(end)||start>now||now>=end||end-start!==frame*60000||!(strike>0))throw Error('No valid opening reference');
 return {slug:m.slug,event:e.slug,start,end,strike,frame};
}
function parseQuote(book,m,now,orderbook){
 const b=book?.marketData,ask=pnum(b?.bestAsk?.value),bid=pnum(b?.bestBid?.value),ts=Date.parse(b?.lastPriceSample?.ts);
 if(b?.marketSlug!==m.slug||b?.state!=='MARKET_STATE_OPEN')throw Error('Quote market not open');
 if(!(bid>=0&&ask<=1&&bid<=ask&&ask>0))throw Error('Two-sided quote unavailable');
 if(!Number.isFinite(ts)||now-ts>20000||ts-now>3000)throw Error('Quote source timestamp stale or missing');
 const ob=orderbook?.marketData, offer=ob?.offers?.[0], buy=ob?.bids?.[0];
 const matched=ob?.marketSlug===m.slug&&Math.abs(pnum(offer?.px?.value)-ask)<1e-8&&Math.abs(pnum(buy?.px?.value)-bid)<1e-8;
 return {upAsk:ask,upBid:bid,downAsk:1-bid,downBid:1-ask,spread:ask-bid,ts,upDepth:matched?pnum(offer.qty):0,downDepth:matched?pnum(buy.qty):0};
}
function mergeHistory(a,old,now){
 const rows=a?.series?.find(x=>x.asset?.symbol==='btc')?.candles||[];
 const merged=new Map(old.filter(x=>x.t>=now-950000).map(x=>[x.t,x]));
 for(const x of rows){const t=Number(x.timestamp)*1000,c=pnum(x.close),ticks=pnum(x.tickCount);if(c>0&&Number.isFinite(t)&&t<=now&&ticks>0)merged.set(t,{t,c,ticks})}
 return [...merged.values()].sort((a,b)=>a.t-b.t)
}
function calc(m,q,p,now){
 const latest=p.at(-1); if(!latest||now-latest.t>12000||p.length<70)throw Error('BTC reference feed stale or incomplete');
 const ago=ms=>p.findLast(x=>x.t<=latest.t-ms);
 const changes=[60,300,900].map(s=>{let v=ago(s*1000);return v&&latest.t-s*1000-v.t<10000?latest.c/v.c-1:null});
 const rem=(m.end-now)/1000, delta=latest.c-m.strike, direction=delta>=0?'UP':'DOWN', abs=Math.abs(delta);
 const recent=p.filter(x=>x.t>=latest.t-60000);
 const moves=recent.slice(1).map((x,i)=>x.c-recent[i].c);
 const sig=Math.sqrt(moves.reduce((s,x)=>s+x*x,0)/Math.max(1,moves.length));
 // Heuristic normal diffusion; not probability calibrated; not a settlement forecast.
 const scale=Math.max(1,sig)*Math.sqrt(Math.max(1,rem)),z=delta/scale, prob=1/(1+Math.exp(-1.6*z));
 const side=prob>=.5?'UP':'DOWN', score=side==='UP'?prob:1-prob,entry=side==='UP'?q.upAsk:q.downAsk,bid=side==='UP'?q.upBid:q.downBid,depth=side==='UP'?q.upDepth:q.downDepth;
 const maxEntry=Math.min(.74,Math.floor((score-.08)*100)/100), shares=Math.floor(Math.min(10,10/(1+.07*(1-entry)))/entry*100)/100,fee=shares*.0695*entry*(1-entry);
 const total=shares*entry+fee, target=.80,targetFee=shares*.0695*target*(1-target);
 const aligned=changes[0]!=null&&changes[1]!=null&&(side==='UP'?changes[0]>0&&changes[1]>0:changes[0]<0&&changes[1]<0);
 const eligible=rem>=45&&entry>=.10&&entry<=maxEntry&&q.spread<=.03&&aligned&&depth>=shares&&total<=10;
 return {m,q,p,latest,changes,rem,delta,direction,side,score,entry,bid,maxEntry,shares,fee,total,target,targetFee,targetNet:shares*target-targetFee-total,eligible,now,reason:eligible?'Reference and momentum agree; price passes experimental filter.':'Waiting for price, momentum, depth, spread and time gates.'};
}
const polyReadOnly=true;
const paper={cash:0,rows:[],open:null};
let autoPaper=false;
function paperProcess(){}
function paperSave(){}
const freshRef=(now=Date.now())=>{const x=pstate.history.at(-1);return !pstate.refError&&x&&now-x.t<=12000&&now>=x.t?x:null};
const freshMarket=(f,now=Date.now())=>{const x=pstate.frames[f].market;return x&&x.event===slugFor(f,now)&&now<x.end&&now-pstate.frames[f].marketAt<=30000?x:null};
const freshQuote=(f,now=Date.now())=>{const x=pstate.frames[f];return !x.error&&freshMarket(f,now)&&x.quote&&now-x.quote.ts<=20000&&now-x.quoteAt<=10000&&x.quote.ts<=now+3000?x.quote:null};
function freshSignal(f,now=Date.now()){
 const m=freshMarket(f,now),q=freshQuote(f,now),r=freshRef(now);
 if(!m||!q||!r)return null;
 try{return calc(m,q,pstate.history,now)}catch{return null}
}
function expirePaper(now){if(!polyReadOnly&&paper.open&&now>=paper.open.end){paper.rows.push({...paper.open,status:'unresolved — no exit quote',net:null});paper.open=null;paperSave()}}
async function polyPoll(){
 if(page!==5||pstate.loading||document.hidden)return;
 const token=++pstate.token,now=Date.now();pstate.loading=true;
 const current=()=>pstate.token===token&&page===5;
 const safe=async fn=>{try{return await fn()}catch(e){return {error:e.message||'Feed unavailable'}}};
 const refPromise=safe(async()=>{const prev=pstate.history,latest=prev.at(-1)?.t,from=Math.floor((latest&&now-latest<30000&&prev.length>=70?latest-8000:now-930000)/1000);
 const raw=await pget('/v1/asset-prices/history?assets=crypto%3Abtc&from='+from+'&to=0&bucket=ASSET_PRICE_BUCKET_1S');
 const history=mergeHistory(raw,prev,Date.now());if(!history.length)throw Error('Reference history unavailable');return {history}});
 const framePromises=[5,15].map(f=>safe(async()=>{
  const o=pstate.frames[f],slug=slugFor(f,now),cached=o.market?.event===slug&&now-o.marketAt<20000;
  const [market,raw,book]=await Promise.all([cached?Promise.resolve(o.market):pget('/v1/events/slug/'+slug).then(e=>parseMarket(e,f,Date.now())),safe(()=>pget('/v1/markets/cpc-'+slug+'/bbo')),pget('/v1/markets/cpc-'+slug+'/book').catch(()=>null)]);
  const at=Date.now();if(slug!==slugFor(f,at)||at>=market.end)throw Error('Market rolled over');
  const result={market,marketAt:cached?o.marketAt:at,quote:null,quoteAt:at,error:''};
  try{if(raw.error)throw Error(raw.error);result.quote=parseQuote(raw,market,at,book)}catch(e){result.error=e.message}
  return result;
 }));
 try{
  // Commit independent feeds as soon as each finishes; a failed 5m request does not block 15m.
  await Promise.all([refPromise.then(r=>{if(!current())return;if(r.error)pstate.refError=r.error;else{pstate.history=r.history;pstate.refError=''}renderPoly()}),
  ...framePromises.map((p,i)=>p.then(r=>{if(!current())return;const f=[5,15][i];if(r.market)pstate.frames[f]=r;else pstate.frames[f].error=r.error;renderPoly()}))]);
  if(!current()||document.hidden)return;
  const at=Date.now(),signals=[5,15].map(f=>freshSignal(f,at)).filter(Boolean);
  // One simulated account and one position; first service an existing position, then allow at most one new entry.
  if(paper.open){const match=signals.find(s=>s.m.slug===paper.open.slug);if(match)paperProcess(match,false)}
  expirePaper(at);
  if(!paper.open&&autoPaper){const eligible=signals.filter(s=>s.eligible).sort((a,b)=>b.targetNet-a.targetNet||a.m.frame-b.m.frame);if(eligible[0])paperProcess(eligible[0])}
 }finally{if(current()){pstate.loading=false;renderPoly()}}
}
// Coinbase public spot match stream. Maker side is reversed to obtain taker direction.
function flowConnect(){
 if(page!==5||document.hidden||pstate.socket)return;
 try{const ws=new WebSocket('wss://ws-feed.exchange.coinbase.com');pstate.socket=ws;
 ws.onopen=()=>{if(pstate.socket===ws)ws.send(JSON.stringify({type:'subscribe',product_ids:['BTC-USD'],channels:['matches']}))};
 ws.onmessage=e=>{if(pstate.socket!==ws)return;try{const m=JSON.parse(e.data),t=Date.parse(m.time),size=pnum(m.size),price=pnum(m.price),now=Date.now();if(m.type!=='match'||m.product_id!=='BTC-USD'||!['buy','sell'].includes(m.side)||!Number.isFinite(t)||Math.abs(now-t)>15000||!(size>0&&price>0))return;
 if(pstate.flow.some(x=>x.id===m.trade_id))return;
 pstate.flow.push({t,usd:size*price,buy:m.side==='sell',id:m.trade_id});pstate.flow=pstate.flow.filter(x=>x.t>=now-15000).slice(-2000);
 }catch{}};
 ws.onclose=()=>{if(pstate.socket!==ws)return;pstate.socket=null;pstate.flow=[];pstate.retry=setTimeout(flowConnect,4000)};
 ws.onerror=()=>ws.close();
 }catch{pstate.retry=setTimeout(flowConnect,4000)}
}
function flowStop(){clearTimeout(pstate.retry);const ws=pstate.socket;pstate.socket=null;pstate.flow=[];if(ws)ws.close()}
function flowSummary(now=Date.now()){
 const rows=pstate.flow.filter(x=>x.t>=now-15000&&x.t<=now+1000),last=Math.max(...rows.map(x=>x.t));
 if(pstate.socket?.readyState!==1||!rows.length||now-last>5000)return null;
 const total=rows.reduce((s,x)=>s+x.usd,0),buy=rows.reduce((s,x)=>s+(x.buy?x.usd:0),0);return total>0?{buy:buy/total,total,count:rows.length,age:now-last}:null
}
function age(t,now){return Number.isFinite(t)?Math.max(0,Math.floor((now-t)/1000))+'s':'—'}
function clock(end,now){if(!Number.isFinite(end)||end<=now)return '—';const s=Math.ceil((end-now)/1000);return Math.floor(s/60)+':'+String(s%60).padStart(2,'0')}
function chart(now){
 const ref=freshRef(now),p=pstate.history.filter(x=>x.t>=now-pstate.range*60000),markets=[5,15].map(f=>freshMarket(f,now)).filter(Boolean);
 if(!ref||p.length<2)return '<div class="fd-empty">Waiting for verified BTC reference history</div>';
 const values=[...p.map(x=>x.c),...markets.map(m=>m.strike)],lo=Math.min(...values),hi=Math.max(...values),span=Math.max(10,hi-lo),bottom=lo-span*.12,top=hi+span*.12;
 const x=t=>12+(t-(now-pstate.range*60000))/(pstate.range*60000)*476, y=v=>18+(top-v)/(top-bottom)*124;
 const selected=p.filter((_,i)=>i%Math.max(1,Math.ceil(p.length/180))===0||i===p.length-1),points=selected.map(a=>x(a.t).toFixed(1)+','+y(a.c).toFixed(1)).join(' ');
 const lines=markets.map(m=>'<line x1="12" x2="488" y1="'+y(m.strike)+'" y2="'+y(m.strike)+'" stroke="'+(m.frame===5?'#fbbd72':'#a4a1fc')+'" stroke-dasharray="5 5" stroke-width="1.4"/>').join('');
 return '<svg class="fd-chart" viewBox="0 0 500 160" role="img" aria-label="BTC reference with current contract price to beat lines"><defs><linearGradient id="fd-fill" x2="0" y2="1"><stop stop-color="#63d7ee" stop-opacity=".20"/><stop offset="1" stop-color="#63d7ee" stop-opacity="0"/></linearGradient></defs>'+[18,49,80,111,142].map(v=>'<path d="M12 '+v+'H488" stroke="#24323e"/>').join('')+lines+'<polygon points="'+x(selected[0].t)+',142 '+points+' '+x(ref.t)+',142" fill="url(#fd-fill)"/><polyline fill="none" stroke="#65ddef" stroke-width="2.3" stroke-linejoin="round" points="'+points+'"/><circle cx="'+x(ref.t)+'" cy="'+y(ref.c)+'" r="4" fill="#a5efff"/></svg>'
}
function signalView(f,s,now){
 const open=paper.open,last=paper.rows.at(-1);let label='WAIT',tone='wait',side='—',entry='—',target='—',note='Waiting for fresh reference, quotes and history.';
 if(open?.frame===f){side=open.side;entry=cents(open.entry);target='80¢';if(!s||open.slug!==s.m.slug)note='Open paper position · exit quote unavailable';else{const bid=side==='UP'?s.q.upBid:s.q.downBid;const exit=bid>=.80||bid<=open.entry*.75||s.rem<=20;label=exit?'EXIT CHECK':'HOLD '+side;tone=exit?'wait':side.toLowerCase();note='Sell '+cents(bid)+' · risk threshold '+cents(open.entry*.75)}}
 else if(last?.frame===f&&last?.slug===s?.m.slug&&last.net!==null){label='EXITED';tone='closed';side=last.side;entry=cents(last.entry);target=cents(last.exit);note='Simulated net '+money(last.net)}
 else if(paper.rows.some(r=>r.net===null)){note='Unresolved paper exit · entries paused'}
 else if(s){side=s.side;if(s.eligible&&(polyReadOnly||(!paper.open&&paper.cash>=s.total))){label='ENTER '+side+'?';tone=side.toLowerCase();entry=cents(s.entry);target='80¢';note='Experimental candidate · '+s.shares.toFixed(2)+' shares / '+money(s.total)+' est. cost'}else note='No qualifying paper entry · price, momentum, depth or time gate'}
 return '<div class="fd-signal '+tone+'"><span class="fd-label">PAPER SIGNAL · UNVALIDATED</span><strong>'+label+'</strong><div class="fd-siggrid"><div><span>Entry</span><b>'+entry+'</b></div><div><span>Exit target</span><b>'+target+'</b></div></div><p>'+note+'</p></div>';
}
function frameCard(f,now){
 const m=freshMarket(f,now),q=freshQuote(f,now),ref=freshRef(now),s=freshSignal(f,now),delta=m&&ref?ref.c-m.strike:null,dir=delta===null?'WAIT':delta>0?'UP':delta<0?'DOWN':'EVEN',tone=dir==='UP'?'up':dir==='DOWN'?'down':'wait';
 return '<section class="fd-frame fd-'+f+'"><div class="fd-framehead"><span class="fd-framepill">'+f+' MIN</span><span class="fd-clock">'+clock(m?.end,now)+'</span></div><span class="fd-label">REFERENCE DIRECTION</span><div class="fd-direction '+tone+'">'+dir+'</div><div class="fd-strike"><span>Price to beat</span><b>'+(m?money(m.strike):'—')+'</b><span class="'+tone+'">'+(delta===null?'No verified reference':(delta>=0?'+':'−')+money(Math.abs(delta))+' vs strike')+'</span></div><div class="fd-quotes">'+['UP','DOWN'].map(side=>'<div class="'+side.toLowerCase()+'"><b>'+side+'</b><small>ASK <strong>'+cents(q?.[side.toLowerCase()+'Ask'])+'</strong></small><small>BID <strong>'+cents(q?.[side.toLowerCase()+'Bid'])+'</strong></small></div>').join('')+'</div><p class="fd-age">'+(q?'Quote '+age(q.ts,now)+' ago · '+(q.spread*100).toFixed(1)+'¢ spread':'Quotes unavailable / stale'+(pstate.frames[f].error?' · '+esc(pstate.frames[f].error):''))+'</p>'+signalView(f,s,now)+'</section>'
}
function polyPage(){return '<h1>BTC Live desk</h1><div id="polybody"></div>'}
function setPolyRange(n){pstate.range=n;renderPoly()}
function togglePaper(){}
function renderPoly(){
 const root=$('#polybody');if(!root)return;const now=Date.now(),ref=freshRef(now),flow=flowSummary(now),freshCount=[5,15].filter(f=>freshQuote(f,now)).length;
 const status=ref&&freshCount===2?'LIVE':ref||freshCount?'PARTIAL':'WAITING';
 const account='';
 const focused=document.activeElement?.closest?.('#polybody button'), focusKey=focused?.getAttribute('onclick');
 root.innerHTML='<div class="fd-desk"><div class="fd-topline"><span class="fd-label">POLYMARKET US · PAPER ONLY</span><span class="fd-status '+(status==='LIVE'?'up':'wait')+'">'+status+'</span></div><section class="fd-panel fd-price"><div class="fd-row"><div><span class="fd-label">BTC / USD · BRTI REFERENCE</span><div class="fd-pricevalue">'+(ref?money(ref.c):'—')+'</div><span class="fd-age">'+(ref?'Source '+age(ref.t,now)+' ago':'Reference stale / unavailable'+(pstate.refError?' · '+esc(pstate.refError):''))+'</span></div><button class="fd-button" onclick="polyPoll()" '+(pstate.loading?'disabled':'')+'>Refresh</button></div>'+chart(now)+'<div class="fd-row fd-chartbottom"><div class="fd-legend"><span>5m strike</span><span>15m strike</span></div><div class="fd-ranges">'+[1,5,15].map(n=>'<button aria-pressed="'+(n===pstate.range)+'" onclick="setPolyRange('+n+')">'+n+'m</button>').join('')+'</div></div></section><div class="fd-dual">'+[5,15].map(f=>frameCard(f,now)).join('')+'</div><section class="fd-panel fd-flow"><div class="fd-row"><div><h2>Order flow</h2><span class="fd-label">COINBASE SPOT · TAKER NOTIONAL · 15S</span></div><span class="fd-age">'+(flow?age(now-flow.age,now)+' ago':'Unavailable')+'</span></div>'+(flow?'<div class="fd-row"><b class="up">Buyers '+(flow.buy*100).toFixed(1)+'%</b><b class="down">Sellers '+((1-flow.buy)*100).toFixed(1)+'%</b></div><div class="fd-flowbar"><div style="width:'+(flow.buy*100)+'%"></div></div><p>'+money(flow.total)+' observed · '+flow.count+' matches. Spot flow is not settlement data.</p>':'<div class="fd-empty fd-flowempty">Waiting for fresh observed trades</div>')+'</section>'+account+'<p class="fd-note">Market direction is not a trade call. Signals use an existing experimental heuristic; targets, fees and fills are estimates. No validated profitability. '+(polyReadOnly?'Read-only research display; no positions or orders.':'Test entries are off until enabled for this session.')+'</p></div>';
 if(focusKey)Array.from(root.querySelectorAll('button')).find(b=>b.getAttribute('onclick')===focusKey)?.focus({preventScroll:true})
}
function startPoly(){renderPoly();polyPoll();flowConnect();clearInterval(pstate.timer);clearInterval(pstate.nowTimer);pstate.timer=setInterval(polyPoll,2000);pstate.nowTimer=setInterval(()=>{if(page===5){expirePaper(Date.now());renderPoly()}},1000)}
function stopPoly(){clearInterval(pstate.timer);clearInterval(pstate.nowTimer);flowStop();pstate.token++;pstate.loading=false;pstate.frames={5:{},15:{}};pstate.history=[];pstate.refError='';autoPaper=false}
document.addEventListener('visibilitychange',()=>{if(page!==5)return;if(document.hidden){flowStop();autoPaper=false}else{flowConnect();polyPoll()}});
window.addEventListener('pageshow',()=>{if(page===5){flowConnect();polyPoll()}});
